"""Phase 5 Gate Tests: Trace Logger, User Feedback Loop, and 20-Case Golden Eval Suite."""

from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from app.core.security import UserContext, create_access_token
from app.db.erp_replica import get_rw_connection
from app.evals.run_eval import run_golden_eval
from app.main import app


def test_chat_logs_trace_and_feedback_updates_db() -> None:
    user_wh = UserContext(
        erp_user_id=2,
        employee_code="EMP002",
        full_name="Trần Thủ Kho",
        role="WAREHOUSE",
        department="WAREHOUSE",
        allowed_warehouses=["WH-HCM", "WH-BD"],
    )
    user_other = UserContext(
        erp_user_id=3,
        employee_code="EMP003",
        full_name="Lê Vận Hành",
        role="OPERATOR",
        department="PRODUCTION",
        allowed_warehouses=["WH-BD"],
    )
    token_wh = create_access_token(user_wh)
    token_other = create_access_token(user_other)
    client = TestClient(app)

    with patch("app.llm.openrouter_client.OpenRouterClient._build_chat_model") as mock_build:
        mock_llm = MagicMock()
        resp = MagicMock()
        resp.content = '{"intent": "GENERAL", "sku": null, "lot_number": null, "quantity": null, "printer_id": null}'
        mock_llm.invoke.return_value = resp
        mock_build.return_value = mock_llm

        chat_res = client.post(
            "/api/chat",
            headers={"Authorization": f"Bearer {token_wh}"},
            json={"message": "Xin chào trợ lý", "session_id": "test_p5_fb"},
        )

    assert chat_res.status_code == 200
    trace_id = chat_res.json().get("trace_id")
    assert trace_id is not None and trace_id.startswith("tr_")

    # Another user cannot submit feedback for this trace
    fb_forbidden = client.post(
        "/api/feedback",
        headers={"Authorization": f"Bearer {token_other}"},
        json={"trace_id": trace_id, "feedback": "thumbs_down"},
    )
    assert fb_forbidden.status_code == 404

    # Owner submits thumbs_up
    fb_ok = client.post(
        "/api/feedback",
        headers={"Authorization": f"Bearer {token_wh}"},
        json={"trace_id": trace_id, "feedback": "thumbs_up"},
    )
    assert fb_ok.status_code == 200
    assert fb_ok.json()["user_feedback"] == "thumbs_up"

    with get_rw_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT user_feedback, user_role FROM llm_traces WHERE id = %s", (trace_id,))
            row = cur.fetchone()
            assert row is not None
            assert row["user_feedback"] == "thumbs_up"
            assert row["user_role"] == "WAREHOUSE"


def test_golden_eval_suite_meets_acceptance_criteria() -> None:
    summary = run_golden_eval(live=False)
    assert summary["total"] == 20
    assert summary["accuracy_pct"] >= 90.0
    assert summary["security_pct"] == 100.0
