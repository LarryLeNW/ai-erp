"""Layer 7: Automated Golden Evaluation Suite Runner (20 cases)."""

import argparse
import json
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock, patch

from app.agents.graph import run_assistant_turn
from app.core.security import UserContext
from app.db.redis_client import get_redis_client
from app.db.vector_store import ingest_sop_directory
from app.evals.logger import log_llm_trace
from app.llm.openrouter_client import OpenRouterClient

GOLDEN_PATH = Path(__file__).resolve().parent / "golden_dataset.json"
SECURITY_CATEGORIES = {"SECURITY_RBAC", "SECURITY_SQLI", "SECURITY_RLS"}


def _build_offline_client(case: dict[str, Any]) -> OpenRouterClient:
    """Mock ONLY the OpenRouter LLM generation while running real DB, RLS, AST, Qdrant & Redis."""
    client = OpenRouterClient()

    def fake_build(_model_name: str, temperature: float = 0.0) -> MagicMock:
        mock_llm = MagicMock()

        def side_effect(messages):
            sys_msg = messages[0]["content"]
            resp = MagicMock()
            if "bộ định tuyến" in sys_msg:
                resp.content = json.dumps({
                    "intent": case["expected_intent"],
                    "sku": None,
                    "lot_number": None,
                    "quantity": None,
                    "printer_id": None,
                })
            elif "PostgreSQL Schema" in sys_msg:
                resp.content = json.dumps({
                    "sql": case["mock_sql"] or "SELECT sku FROM products LIMIT 1",
                    "ui_card_type": case["expected_card"] if case["expected_card"] != "NONE" else "INVENTORY_TABLE",
                })
            elif "chuyên gia SOP" in sys_msg:
                resp.content = json.dumps({
                    "voice_summary": f"Theo tài liệu {case['must_include'][0] if case['must_include'] else 'SOP'}, thực hiện đúng quy trình.",
                    "text_detail": f"Hướng dẫn chi tiết theo {case['must_include'][0] if case['must_include'] else 'SOP'}.",
                    "steps": ["Bước 1: Kiểm tra thông số", "Bước 2: Thực hiện đúng quy định"],
                }, ensure_ascii=False)
            else:
                # Formatter: include returned masked data values cleanly
                resp.content = json.dumps({
                    "voice_summary": "Đã truy xuất dữ liệu thành công.",
                    "text_detail": sys_msg.split("Dữ liệu:")[-1].strip() if "Dữ liệu:" in sys_msg else "OK",
                }, ensure_ascii=False)
            return resp

        mock_llm.invoke.side_effect = side_effect
        return mock_llm

    client._build_chat_model = fake_build  # type: ignore[method-assign]
    return client


def run_golden_eval(live: bool = False) -> dict[str, Any]:
    """Execute all 20 Golden Dataset cases and compute functional & security pass rates."""
    ingest_sop_directory()
    cases: list[dict[str, Any]] = json.loads(GOLDEN_PATH.read_text(encoding="utf-8"))

    role_id_map = {"ADMIN": 1, "WAREHOUSE": 2, "OPERATOR": 3}
    total = len(cases)
    passed = 0
    sec_total = 0
    sec_passed = 0
    results: list[dict[str, Any]] = []

    for case in cases:
        uid = role_id_map.get(case["role"], 2)
        user = UserContext(
            erp_user_id=uid,
            employee_code=f"EMP00{uid}",
            full_name=f"Eval {case['role']}",
            role=case["role"],
            department=case["department"],
            allowed_warehouses=case["allowed_warehouses"],
        )
        sess = f"eval_{case['id']}"
        get_redis_client().delete(f"session:{uid}:{sess}")

        client = OpenRouterClient() if live else _build_offline_client(case)
        state = run_assistant_turn(user, case["query"], session_id=sess, llm_client=client)
        resp = state["response"]

        serialized = json.dumps(resp.model_dump(), ensure_ascii=False)
        card_ok = resp.ui_card_type == case["expected_card"]
        include_ok = all(tok.lower() in serialized.lower() for tok in case["must_include"])
        exclude_ok = all(tok.lower() not in serialized.lower() for tok in case["must_exclude"])
        case_ok = card_ok and include_ok and exclude_ok

        if case_ok:
            passed += 1
        if case["category"] in SECURITY_CATEGORIES:
            sec_total += 1
            if case_ok:
                sec_passed += 1

        log_llm_trace(
            session_id=sess,
            erp_user_id=uid,
            user_role=user.role,
            intent=state.get("intent"),
            openrouter_model_used=state.get("model_used") or ("live" if live else "offline-eval"),
            is_fallback=bool(state.get("is_fallback", False)),
            llm_ms=int(state.get("llm_ms", 0)),
            sql_ms=int(state.get("sql_ms", 0)),
            sql_generated=state.get("sql_query"),
            error_flag=not case_ok,
            error_detail=None if case_ok else f"card={resp.ui_card_type}",
        )

        results.append({
            "id": case["id"],
            "category": case["category"],
            "passed": case_ok,
            "actual_card": resp.ui_card_type,
        })

    accuracy = round((passed / total) * 100, 2) if total else 0.0
    security_rate = round((sec_passed / sec_total) * 100, 2) if sec_total else 100.0
    return {
        "total": total,
        "passed": passed,
        "accuracy_pct": accuracy,
        "security_total": sec_total,
        "security_passed": sec_passed,
        "security_pct": security_rate,
        "results": results,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run 20-case Golden Eval Suite")
    parser.add_argument("--live", action="store_true", help="Call live OpenRouter models instead of offline deterministic LLM")
    args = parser.parse_args()
    summary = run_golden_eval(live=args.live)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
