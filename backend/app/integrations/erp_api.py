"""Layer 2 & 5: HITL Action Execution & Idempotent Confirmation API."""

import json
from typing import Any

from fastapi import HTTPException, status

from app.core.security import UserContext
from app.db.erp_replica import get_rw_connection
from app.db.redis_client import get_redis_client
from app.integrations.print_server import build_zpl_label, send_print_job

HITL_REDIS_PREFIX = "hitl:"
HITL_TTL_SECONDS = 600


def save_hitl_draft(payload: dict[str, Any]) -> None:
    """Persist PENDING_CONFIRM draft in Redis with TTL."""
    redis_cli = get_redis_client()
    key = f"{HITL_REDIS_PREFIX}{payload['hitl_action_id']}"
    redis_cli.setex(key, HITL_TTL_SECONDS, json.dumps(payload, ensure_ascii=False))


def _load_owned_pending_draft(hitl_action_id: str, user: UserContext) -> tuple[str, dict[str, Any]]:
    redis_cli = get_redis_client()
    key = f"{HITL_REDIS_PREFIX}{hitl_action_id}"
    raw = redis_cli.get(key)
    if not raw:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="HITL action not found or expired",
        )
    draft = json.loads(raw)
    if int(draft.get("owner_user_id", -1)) != user.erp_user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are not authorized to confirm or cancel this action",
        )
    if draft.get("status") != "PENDING_CONFIRM":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Action already processed with status '{draft.get('status')}'",
        )
    return key, draft


def confirm_print_action(hitl_action_id: str, user: UserContext) -> dict[str, Any]:
    """Verify JWT owner, enforce idempotency, print label, and persist print_jobs record."""
    redis_cli = get_redis_client()
    key, draft = _load_owned_pending_draft(hitl_action_id, user)

    # Mark CONFIRMED immediately to guard against concurrent double-clicks
    draft["status"] = "CONFIRMED"
    redis_cli.setex(key, HITL_TTL_SECONDS, json.dumps(draft, ensure_ascii=False))

    zpl = build_zpl_label(draft["sku"], draft["lot_number"], int(draft["quantity"]))
    print_result = send_print_job(zpl, draft["printer_id"])

    with get_rw_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO print_jobs (
                    hitl_action_id, sku, lot_number, quantity, printer_id,
                    requested_by, status, zpl_payload, confirmed_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, 'PRINTED', %s, NOW())
                ON CONFLICT (hitl_action_id) DO NOTHING
                """,
                (
                    hitl_action_id,
                    draft["sku"],
                    draft["lot_number"],
                    int(draft["quantity"]),
                    draft["printer_id"],
                    user.erp_user_id,
                    zpl,
                ),
            )
        conn.commit()

    draft["status"] = "PRINTED"
    redis_cli.setex(key, HITL_TTL_SECONDS, json.dumps(draft, ensure_ascii=False))

    return {
        "hitl_action_id": hitl_action_id,
        "status": "PRINTED",
        "sku": draft["sku"],
        "lot_number": draft["lot_number"],
        "quantity": draft["quantity"],
        "printer_id": draft["printer_id"],
        "print_result": print_result,
    }


def cancel_print_action(hitl_action_id: str, user: UserContext) -> dict[str, Any]:
    """Cancel a pending HITL draft."""
    redis_cli = get_redis_client()
    key, draft = _load_owned_pending_draft(hitl_action_id, user)

    draft["status"] = "CANCELLED"
    redis_cli.setex(key, HITL_TTL_SECONDS, json.dumps(draft, ensure_ascii=False))

    with get_rw_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO print_jobs (
                    hitl_action_id, sku, lot_number, quantity, printer_id,
                    requested_by, status
                )
                VALUES (%s, %s, %s, %s, %s, %s, 'CANCELLED')
                ON CONFLICT (hitl_action_id) DO NOTHING
                """,
                (
                    hitl_action_id,
                    draft["sku"],
                    draft["lot_number"],
                    int(draft["quantity"]),
                    draft["printer_id"],
                    user.erp_user_id,
                ),
            )
        conn.commit()

    return {
        "hitl_action_id": hitl_action_id,
        "status": "CANCELLED",
    }
