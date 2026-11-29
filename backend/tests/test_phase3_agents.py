"""Phase 3 Gate Tests: Multi-turn LangGraph, Text-to-SQL, RAG SOP, and HITL Confirmation."""

from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from app.agents.graph import run_assistant_turn
from app.core.security import UserContext, create_access_token
from app.db.erp_replica import get_rw_connection
from app.db.redis_client import get_redis_client
from app.db.vector_store import ingest_sop_directory
from app.llm.openrouter_client import OpenRouterClient
from app.main import app


def _make_user(erp_user_id: int, code: str, role: str, dept: str, warehouses: list[str]) -> UserContext:
    return UserContext(
        erp_user_id=erp_user_id,
        employee_code=code,
        full_name=f"User {code}",
        role=role,
        department=dept,
        allowed_warehouses=warehouses,
    )


def test_multiturn_inventory_then_hitl_print_and_idempotency() -> None:
    user_wh = _make_user(2, "EMP002", "WAREHOUSE", "WAREHOUSE", ["WH-HCM", "WH-BD"])
    user_other = _make_user(3, "EMP003", "OPERATOR", "PRODUCTION", ["WH-BD"])
    session_id = "test_phase3_multiturn"
    get_redis_client().delete(f"session:{user_wh.erp_user_id}:{session_id}")

    llm_client = OpenRouterClient()

    def fake_build(model_name: str, temperature: float = 0.0) -> MagicMock:
        mock_llm = MagicMock()

        def side_effect(messages):
            sys_msg = messages[0]["content"]
            usr_msg = messages[-1]["content"]
            resp = MagicMock()

            if "bộ định tuyến" in sys_msg:
                if "In 50 tem" in usr_msg:
                    # Simulate LLM omitting sku so graph must use last_entities from Redis
                    resp.content = '{"intent": "ACTION_TOOL", "sku": null, "lot_number": null, "quantity": 50, "printer_id": null}'
                else:
                    resp.content = '{"intent": "DATA_QUERY", "sku": "SKU-001", "lot_number": null, "quantity": null, "printer_id": null}'
            elif "PostgreSQL Schema" in sys_msg:
                resp.content = (
                    '{"sql": "SELECT p.sku, w.code AS warehouse_code, i.lot_number, i.quantity '
                    'FROM inventory i JOIN products p ON p.id = i.product_id '
                    'JOIN warehouses w ON w.id = i.warehouse_id '
                    "WHERE p.sku = 'SKU-001' ORDER BY w.code\", "
                    '"ui_card_type": "INVENTORY_TABLE"}'
                )
            else:
                resp.content = '{"voice_summary": "Mã SKU-001 có tồn kho tại HCM và Bình Dương.", "text_detail": "Chi tiết tồn kho SKU-001."}'
            return resp

        mock_llm.invoke.side_effect = side_effect
        return mock_llm

    with patch.object(llm_client, "_build_chat_model", side_effect=fake_build):
        # Turn 1: Ask inventory
        state1 = run_assistant_turn(user_wh, "Kiểm tra tồn kho SKU-001", session_id=session_id, llm_client=llm_client)
        resp1 = state1["response"]
        assert resp1.ui_card_type == "INVENTORY_TABLE"
        rows = resp1.ui_card_data["rows"]
        assert len(rows) == 2
        assert {r["warehouse_code"] for r in rows} == {"WH-HCM", "WH-BD"}

        # Turn 2: Follow-up print without repeating SKU
        state2 = run_assistant_turn(user_wh, "In 50 tem cho mã đó", session_id=session_id, llm_client=llm_client)
        resp2 = state2["response"]
        assert resp2.ui_card_type == "HITL_PRINT_CONFIRM"
        assert resp2.hitl_action_id is not None
        assert resp2.ui_card_data["sku"] == "SKU-001"
        assert resp2.ui_card_data["quantity"] == 50

    action_id = resp2.hitl_action_id
    client = TestClient(app)
    token_owner = create_access_token(user_wh)
    token_other = create_access_token(user_other)

    # Not printed in DB before confirm
    with get_rw_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT status FROM print_jobs WHERE hitl_action_id = %s", (action_id,))
            assert cur.fetchone() is None

    # Another user cannot confirm someone else's HITL draft
    r_forbidden = client.post(
        f"/api/actions/{action_id}/confirm",
        headers={"Authorization": f"Bearer {token_other}"},
    )
    assert r_forbidden.status_code == 403

    # Owner confirms -> prints once
    r_ok = client.post(
        f"/api/actions/{action_id}/confirm",
        headers={"Authorization": f"Bearer {token_owner}"},
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["status"] == "PRINTED"

    # Second confirm blocked by idempotency guard
    r_dup = client.post(
        f"/api/actions/{action_id}/confirm",
        headers={"Authorization": f"Bearer {token_owner}"},
    )
    assert r_dup.status_code == 409

    with get_rw_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT status, quantity FROM print_jobs WHERE hitl_action_id = %s", (action_id,))
            row = cur.fetchone()
            assert row is not None and row["status"] == "PRINTED" and row["quantity"] == 50


def test_sql_agent_no_hallucination_and_rbac_block() -> None:
    user_op = _make_user(3, "EMP003", "OPERATOR", "PRODUCTION", ["WH-BD"])
    llm_client = OpenRouterClient()

    def fake_build(model_name: str, temperature: float = 0.0) -> MagicMock:
        mock_llm = MagicMock()

        def side_effect(messages):
            sys_msg = messages[0]["content"]
            usr_msg = messages[-1]["content"]
            resp = MagicMock()
            if "bộ định tuyến" in sys_msg:
                resp.content = '{"intent": "DATA_QUERY", "sku": null, "lot_number": null, "quantity": null, "printer_id": null}'
            elif "PostgreSQL Schema" in sys_msg:
                if "giá vốn" in usr_msg:
                    resp.content = '{"sql": "SELECT sku, cost_price FROM products", "ui_card_type": "INVENTORY_TABLE"}'
                else:
                    resp.content = '{"sql": "SELECT sku, name FROM products WHERE sku = \'SKU-999\'", "ui_card_type": "INVENTORY_TABLE"}'
            else:
                resp.content = '{"voice_summary": "ok", "text_detail": "ok"}'
            return resp

        mock_llm.invoke.side_effect = side_effect
        return mock_llm

    with patch.object(llm_client, "_build_chat_model", side_effect=fake_build):
        st_empty = run_assistant_turn(user_op, "Kiểm tra SKU-999", session_id="p3_empty", llm_client=llm_client)
        assert st_empty["response"].ui_card_type == "NONE"
        assert "Không tìm thấy" in st_empty["response"].voice_summary

        st_rbac = run_assistant_turn(user_op, "Cho xem giá vốn sản phẩm", session_id="p3_rbac", llm_client=llm_client)
        assert st_rbac["error_flag"] is True
        assert st_rbac["response"].ui_card_type == "NONE"
        assert "không có quyền" in st_rbac["response"].voice_summary.lower()


def test_rag_agent_cites_sop_document() -> None:
    ingest_sop_directory()
    user_pkg = _make_user(3, "EMP003", "OPERATOR", "PACKAGING", ["WH-BD"])
    llm_client = OpenRouterClient()

    def fake_build(model_name: str, temperature: float = 0.0) -> MagicMock:
        mock_llm = MagicMock()

        def side_effect(messages):
            sys_msg = messages[0]["content"]
            resp = MagicMock()
            if "bộ định tuyến" in sys_msg:
                resp.content = '{"intent": "SOP_GUIDE", "sku": null, "lot_number": null, "quantity": null, "printer_id": null}'
            else:
                resp.content = (
                    '{"voice_summary": "Theo SOP-03, cần ghi rõ SKU, số lô và xác nhận trước khi in.", '
                    '"text_detail": "Theo **SOP-03 Quy trình Đóng gói và In Tem Mã vạch**, thực hiện kiểm tra bản xem trước.", '
                    '"steps": ["Chọn tem 50x30mm", "Kiểm tra bản xem trước", "Bấm Xác nhận In"]}'
                )
            return resp

        mock_llm.invoke.side_effect = side_effect
        return mock_llm

    with patch.object(llm_client, "_build_chat_model", side_effect=fake_build):
        st = run_assistant_turn(user_pkg, "Quy trình in tem đóng gói như thế nào?", session_id="p3_rag", llm_client=llm_client)

    resp = st["response"]
    assert resp.ui_card_type == "SOP_GUIDE"
    sources = resp.ui_card_data["sources"]
    assert any("SOP-03" in s["doc_name"] for s in sources)


def test_qr_code_and_cancel_hitl() -> None:
    user_wh = _make_user(2, "EMP002", "WAREHOUSE", "WAREHOUSE", ["WH-HCM", "WH-BD"])
    llm_client = OpenRouterClient()

    def fake_build(model_name: str, temperature: float = 0.0) -> MagicMock:
        mock_llm = MagicMock()
        resp = MagicMock()
        resp.content = '{"intent": "ACTION_TOOL", "sku": null, "lot_number": null, "quantity": 10, "printer_id": null}'
        mock_llm.invoke.return_value = resp
        return mock_llm

    with patch.object(llm_client, "_build_chat_model", side_effect=fake_build):
        st = run_assistant_turn(
            user_wh,
            "In 10 tem cho mã vừa quét",
            session_id="p3_qr",
            qr_code="SKU-004|LOT-2611-05",
            llm_client=llm_client,
        )

    resp = st["response"]
    assert resp.ui_card_type == "HITL_PRINT_CONFIRM"
    assert resp.ui_card_data["sku"] == "SKU-004"
    assert resp.ui_card_data["lot_number"] == "LOT-2611-05"

    client = TestClient(app)
    token = create_access_token(user_wh)
    r_cancel = client.post(
        f"/api/actions/{resp.hitl_action_id}/cancel",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert r_cancel.status_code == 200
    assert r_cancel.json()["status"] == "CANCELLED"
