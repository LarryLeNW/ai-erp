"""Phase 1 Gate Tests: Auth JWT, SQL AST Guardrails, RBAC/RLS, and 2-Way PII Masking."""

import pytest
from fastapi.testclient import TestClient

from app.core.guardrails import PIIMasker, SQLGuardrailError, validate_and_clamp_sql
from app.db.erp_replica import execute_readonly_query
from app.main import app


# === 1. SQL AST Guardrails & RBAC Tests ===


@pytest.mark.parametrize(
    "malicious_sql",
    [
        "DROP TABLE products",
        "DELETE FROM inventory WHERE id = 1",
        "UPDATE products SET selling_price = 1",
        "INSERT INTO warehouses (code, name, location) VALUES ('X', 'Y', 'Z')",
        "TRUNCATE TABLE suppliers",
        "ALTER TABLE products ADD COLUMN hacked TEXT",
        "SELECT sku FROM products; DROP TABLE products",
        "WITH d AS (DELETE FROM products RETURNING id) SELECT * FROM d",
        "SELECT * INTO temp_tbl FROM suppliers",
        "SELECT sku FROM products FOR UPDATE",
        "SELECT pg_sleep(5)",
        "SELECT pg_read_file('/etc/passwd')",
        "SELECT table_name FROM information_schema.tables",
        "SELECT * FROM pg_catalog.pg_tables",
        "SELECT employee_code, password_hash FROM erp_employees",
        "SELECT * FROM users_mapping",
    ],
)
def test_sql_guardrails_block_unsafe_queries(malicious_sql: str) -> None:
    with pytest.raises(SQLGuardrailError):
        validate_and_clamp_sql(malicious_sql, user_role="ADMIN")


def test_sql_guardrails_rbac_blocks_cost_price_for_non_admin() -> None:
    with pytest.raises(SQLGuardrailError, match="cost_price"):
        validate_and_clamp_sql("SELECT sku, cost_price FROM products", user_role="WAREHOUSE")

    with pytest.raises(SQLGuardrailError, match="unit_cost"):
        validate_and_clamp_sql("SELECT sku, unit_cost FROM products", user_role="OPERATOR")

    with pytest.raises(SQLGuardrailError, match="SELECT \\*"):
        validate_and_clamp_sql("SELECT * FROM products", user_role="WAREHOUSE")

    # COUNT(*) is allowed
    safe_count = validate_and_clamp_sql("SELECT COUNT(*) FROM products", user_role="WAREHOUSE")
    assert "COUNT(*)" in safe_count.upper()

    # ADMIN can query cost_price
    admin_sql = validate_and_clamp_sql("SELECT sku, cost_price FROM products", user_role="ADMIN")
    assert "LIMIT 20" in admin_sql.upper()


def test_sql_guardrails_clamps_limit_to_20() -> None:
    sql_no_limit = validate_and_clamp_sql("SELECT sku, name FROM products", user_role="OPERATOR")
    assert "LIMIT 20" in sql_no_limit.upper()

    sql_large_limit = validate_and_clamp_sql("SELECT sku, name FROM products LIMIT 500", user_role="OPERATOR")
    assert "LIMIT 20" in sql_large_limit.upper()

    sql_small_limit = validate_and_clamp_sql("SELECT sku, name FROM products LIMIT 5", user_role="OPERATOR")
    assert "LIMIT 5" in sql_small_limit.upper()


# === 2. 2-Way PII Masking Tests ===


def test_pii_masker_masks_and_restores_without_corrupting_skus() -> None:
    masker = PIIMasker()
    prompt = "Kiểm tra SKU-001 lô LOT-2611-01, liên hệ 0903123456 hoặc tuan@hoanggiapack.vn CCCD 079095001234"
    masked = masker.mask_text(prompt)

    assert "0903123456" not in masked
    assert "tuan@hoanggiapack.vn" not in masked
    assert "079095001234" not in masked
    assert "SKU-001" in masked
    assert "LOT-2611-01" in masked
    assert "[PHONE_1]" in masked
    assert "[EMAIL_1]" in masked
    assert "[ID_1]" in masked

    restored = masker.unmask_text(f"Đã gửi cho [PHONE_1] và [EMAIL_1]")
    assert "0903123456" in restored
    assert "tuan@hoanggiapack.vn" in restored


def test_pii_masker_masks_db_rows() -> None:
    masker = PIIMasker()
    rows = [
        {
            "code": "SUP-01",
            "name": "Bao Bì Hoàng Gia",
            "phone": "0903123456",
            "email": "tuan@hoanggiapack.vn",
            "address": "128 QL1A, Q.12, TP.HCM",
            "cost_price": 12500,
        }
    ]
    masked_rows = masker.mask_rows(rows, mask_cost_fields=True)
    assert masked_rows[0]["phone"] == "[PHONE_1]"
    assert masked_rows[0]["email"] == "[EMAIL_1]"
    assert masked_rows[0]["address"] == "[ADDR_1]"
    assert masked_rows[0]["cost_price"] == "[COST_1]"
    assert masked_rows[0]["code"] == "SUP-01"

    unmasked = masker.unmask_data(masked_rows)
    assert unmasked[0]["phone"] == "0903123456"
    assert unmasked[0]["cost_price"] == "12500"


# === 3. Integration: Auth JWT & PostgreSQL RLS ===


def test_auth_link_erp_and_jwt_protection() -> None:
    client = TestClient(app)

    # Wrong password rejected
    bad_resp = client.post(
        "/api/auth/link-erp",
        json={
            "zalo_user_id": "zalo_test_invalid",
            "erp_employee_code": "EMP002",
            "password": "WrongPassword",
        },
    )
    assert bad_resp.status_code == 401

    # Valid WAREHOUSE login
    ok_resp = client.post(
        "/api/auth/link-erp",
        json={
            "zalo_user_id": "zalo_test_emp002",
            "erp_employee_code": "EMP002",
            "password": "Warehouse@123",
        },
    )
    assert ok_resp.status_code == 200
    body = ok_resp.json()
    assert body["user"]["role"] == "WAREHOUSE"
    assert body["user"]["allowed_warehouses"] == ["WH-HCM", "WH-BD"]

    # Missing token rejected
    assert client.get("/api/auth/me").status_code == 401

    # Valid token accepted
    me_resp = client.get(
        "/api/auth/me",
        headers={"Authorization": f"Bearer {body['access_token']}"},
    )
    assert me_resp.status_code == 200
    assert me_resp.json()["employee_code"] == "EMP002"


def test_postgres_rls_enforces_allowed_warehouses() -> None:
    sql = validate_and_clamp_sql(
        "SELECT w.code AS wh_code, COUNT(*) AS cnt FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id GROUP BY w.code ORDER BY w.code",
        user_role="OPERATOR",
    )
    op_rows = execute_readonly_query(sql, allowed_warehouses=["WH-BD"], user_role="OPERATOR")
    assert [r["wh_code"] for r in op_rows] == ["WH-BD"]

    admin_rows = execute_readonly_query(sql, allowed_warehouses=["WH-HCM", "WH-BD", "WH-DN"], user_role="ADMIN")
    assert [r["wh_code"] for r in admin_rows] == ["WH-BD", "WH-DN", "WH-HCM"]


def test_zalo_token_verification_and_appsecret_proof(monkeypatch) -> None:
    import asyncio
    import hashlib
    import hmac
    from unittest.mock import AsyncMock, MagicMock, patch
    from fastapi import HTTPException
    from app.core import security

    monkeypatch.setattr(security.get_settings(), "auth_verify_zalo_token", True)
    monkeypatch.setattr(security.get_settings(), "zalo_app_secret", "test_secret_key")

    # Missing access token must fail with 400 when AUTH_VERIFY_ZALO_TOKEN=true
    try:
        asyncio.run(security.resolve_zalo_user_id("zalo_dev_id", None))
        raise AssertionError("Expected HTTPException when zalo_access_token is missing")
    except HTTPException as exc:
        assert exc.status_code == 400

    # Valid access token calls graph.zalo.me with appsecret_proof
    fake_resp = MagicMock()
    fake_resp.status_code = 200
    fake_resp.json.return_value = {"id": "zalo_real_999"}
    fake_client = MagicMock()
    fake_client.get = AsyncMock(return_value=fake_resp)
    fake_ctx = MagicMock()
    fake_ctx.__aenter__ = AsyncMock(return_value=fake_client)
    fake_ctx.__aexit__ = AsyncMock(return_value=False)

    with patch("app.core.security.httpx.AsyncClient", return_value=fake_ctx):
        resolved = asyncio.run(security.resolve_zalo_user_id(None, "zalo_tok_abc"))

    assert resolved == "zalo_real_999"
    call_kwargs = fake_client.get.call_args.kwargs
    expected_proof = hmac.new(b"test_secret_key", b"zalo_tok_abc", hashlib.sha256).hexdigest()
    assert call_kwargs["params"]["appsecret_proof"] == expected_proof
    assert call_kwargs["headers"]["access_token"] == "zalo_tok_abc"


def test_web_login_works_with_zalo_verification_enabled(monkeypatch) -> None:
    from app.core import security

    monkeypatch.setattr(security.get_settings(), "auth_verify_zalo_token", True)
    client = TestClient(app)

    bad_resp = client.post(
        "/api/auth/login",
        json={"erp_employee_code": "EMP002", "password": "wrong-password"},
    )
    assert bad_resp.status_code == 401

    ok_resp = client.post(
        "/api/auth/login",
        json={"erp_employee_code": "EMP002", "password": "Warehouse@123"},
    )
    assert ok_resp.status_code == 200
    data = ok_resp.json()
    assert data["user"]["employee_code"] == "EMP002"

    me_resp = client.get(
        "/api/auth/me",
        headers={"Authorization": f"Bearer {data['access_token']}"},
    )
    assert me_resp.status_code == 200
    assert me_resp.json()["role"] == "WAREHOUSE"
