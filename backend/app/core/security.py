"""Layer 5: Zalo Mini App <-> ERP Identity Mapping, RBAC, and JWT Authentication."""

from datetime import datetime, timedelta, timezone
import hashlib
import hmac
from typing import Any

import bcrypt
import httpx
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from app.core.config import get_settings
from app.db.erp_replica import get_rw_connection

bearer_scheme = HTTPBearer(auto_error=False)


class LinkErpRequest(BaseModel):
    zalo_user_id: str | None = Field(default=None, min_length=1, max_length=128)
    zalo_access_token: str | None = Field(default=None, min_length=1)
    erp_employee_code: str = Field(..., min_length=1, max_length=32)
    password: str = Field(..., min_length=1, max_length=128)


class WebLoginRequest(BaseModel):
    erp_employee_code: str = Field(..., min_length=1, max_length=32)
    password: str = Field(..., min_length=1, max_length=128)


class UserContext(BaseModel):
    erp_user_id: int
    employee_code: str
    full_name: str
    role: str
    department: str
    allowed_warehouses: list[str]


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserContext


async def resolve_zalo_user_id(zalo_user_id: str | None, zalo_access_token: str | None) -> str:
    """Resolve and optionally verify Zalo user ID via Zalo Open API."""
    settings = get_settings()
    if settings.auth_verify_zalo_token:
        if not zalo_access_token:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="zalo_access_token is required when AUTH_VERIFY_ZALO_TOKEN is enabled",
            )
        params: dict[str, str] = {"fields": "id"}
        if settings.zalo_app_secret.strip():
            params["appsecret_proof"] = hmac.new(
                settings.zalo_app_secret.strip().encode("utf-8"),
                zalo_access_token.encode("utf-8"),
                hashlib.sha256,
            ).hexdigest()
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(
                "https://graph.zalo.me/v2.0/me",
                params=params,
                headers={"access_token": zalo_access_token},
            )
        if resp.status_code != 200:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Failed to verify Zalo access token",
            )
        data = resp.json()
        verified_id = data.get("id")
        if not verified_id:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid Zalo token response",
            )
        return str(verified_id)

    if not zalo_user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="zalo_user_id is required in dev mode",
        )
    return zalo_user_id.strip()


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verify plaintext password against bcrypt hash."""
    try:
        return bcrypt.checkpw(plain_password.encode("utf-8"), hashed_password.encode("utf-8"))
    except Exception:
        return False


def create_access_token(user: UserContext) -> str:
    """Create signed JWT embedding ERP identity and RBAC/RLS claims."""
    settings = get_settings()
    now = datetime.now(timezone.utc)
    payload: dict[str, Any] = {
        "sub": str(user.erp_user_id),
        "employee_code": user.employee_code,
        "full_name": user.full_name,
        "role": user.role,
        "department": user.department,
        "allowed_warehouses": user.allowed_warehouses,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=settings.jwt_expire_minutes)).timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str) -> UserContext:
    """Decode and validate JWT into a UserContext."""
    settings = get_settings()
    try:
        payload = jwt.decode(
            token,
            settings.jwt_secret,
            algorithms=[settings.jwt_algorithm],
        )
        return UserContext(
            erp_user_id=int(payload["sub"]),
            employee_code=str(payload["employee_code"]),
            full_name=str(payload["full_name"]),
            role=str(payload["role"]),
            department=str(payload["department"]),
            allowed_warehouses=list(payload.get("allowed_warehouses") or []),
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid or expired token: {exc}",
        ) from exc


def _fetch_authenticated_employee(cur: Any, erp_employee_code: str, password: str) -> dict[str, Any]:
    """Validate ERP employee credentials and return the database row."""
    cur.execute(
        """
        SELECT id, employee_code, full_name, password_hash, role, department, allowed_warehouses, is_active
        FROM erp_employees
        WHERE employee_code = %s
        """,
        (erp_employee_code.strip(),),
    )
    emp = cur.fetchone()
    if not emp or not emp["is_active"] or not verify_password(password, emp["password_hash"]):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid ERP employee code or password",
        )
    return emp


def _build_token_response(emp: dict[str, Any]) -> TokenResponse:
    user = UserContext(
        erp_user_id=emp["id"],
        employee_code=emp["employee_code"],
        full_name=emp["full_name"],
        role=emp["role"],
        department=emp["department"],
        allowed_warehouses=list(emp["allowed_warehouses"] or []),
    )
    return TokenResponse(access_token=create_access_token(user), user=user)


async def link_zalo_to_erp(req: LinkErpRequest) -> TokenResponse:
    """Authenticate ERP credentials, persist Zalo<->ERP mapping, and return JWT."""
    verified_zalo_id = await resolve_zalo_user_id(req.zalo_user_id, req.zalo_access_token)

    with get_rw_connection() as conn:
        with conn.cursor() as cur:
            emp = _fetch_authenticated_employee(cur, req.erp_employee_code, req.password)
            cur.execute(
                """
                INSERT INTO users_mapping (zalo_user_id, erp_user_id, linked_at, last_login_at)
                VALUES (%s, %s, NOW(), NOW())
                ON CONFLICT (zalo_user_id)
                DO UPDATE SET erp_user_id = EXCLUDED.erp_user_id, last_login_at = NOW()
                """,
                (verified_zalo_id, emp["id"]),
            )
        conn.commit()

    return _build_token_response(emp)


def login_web_erp(req: WebLoginRequest) -> TokenResponse:
    """Authenticate standalone Web ERP credentials without Zalo identity mapping."""
    with get_rw_connection() as conn:
        with conn.cursor() as cur:
            emp = _fetch_authenticated_employee(cur, req.erp_employee_code, req.password)
    return _build_token_response(emp)


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> UserContext:
    """FastAPI dependency extracting UserContext from Bearer JWT."""
    if not credentials or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Authorization Bearer token",
        )
    return decode_access_token(credentials.credentials)
