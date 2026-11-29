"""Layer 4: Text-to-SQL Agent with RBAC schema filtering, 2-retry loop, Guardrails, and No-Hallucination."""

from decimal import Decimal
import json
import time
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.core.guardrails import PIIMasker, SQLGuardrailError, validate_and_clamp_sql
from app.core.security import UserContext
from app.db.erp_replica import execute_readonly_query
from app.llm.openrouter_client import OpenRouterClient
from app.schemas.response import AssistantResponse


class SQLGenerationPlan(BaseModel):
    sql: str = Field(..., description="Single PostgreSQL SELECT query")
    ui_card_type: Literal["INVENTORY_TABLE", "PRODUCTION_STATUS", "SUPPLIER_LIST"] = "INVENTORY_TABLE"


class FormattedTextOutput(BaseModel):
    voice_summary: str = Field(..., description="Lời đọc tiếng Việt tự nhiên đọc đầy đủ tất cả các dòng dữ liệu, không markdown")
    text_detail: str = Field(..., description="Chi tiết dạng Markdown")


def get_schema_prompt(user_role: str) -> str:
    """Return PostgreSQL schema description strictly filtered by user role."""
    product_cols = "id, sku, name, category, unit, selling_price"
    if user_role.upper() == "ADMIN":
        product_cols += ", cost_price"

    return f"""PostgreSQL Schema (CHỈ ĐƯỢC DÙNG CÁC BẢNG & CỘT SAU):
1. warehouses(id, code, name, location) -- code mẫu: 'WH-HCM', 'WH-BD', 'WH-DN'
2. products({product_cols}) -- sku mẫu: 'SKU-001'..'SKU-020'
3. inventory(id, product_id, warehouse_id, lot_number, quantity, min_stock_level, updated_at)
4. production_orders(id, order_code, product_id, warehouse_id, department, planned_qty, completed_qty, status, due_date)
   -- status: 'PLANNED', 'IN_PROGRESS', 'DELAYED', 'COMPLETED'
5. suppliers(id, code, name, contact_name, phone, email, address, rating)
Quy tắc:
- CHỈ sinh 1 câu SELECT hợp lệ cho PostgreSQL, KHÔNG dùng SELECT * trên products nếu không phải ADMIN.
- Luôn JOIN warehouses/products để hiển thị code/sku/name dễ hiểu, và LIMIT <= 20."""


def _json_safe_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    safe: list[dict[str, Any]] = []
    for r in rows:
        item: dict[str, Any] = {}
        for k, v in r.items():
            if isinstance(v, Decimal):
                item[k] = float(v)
            elif hasattr(v, "isoformat"):
                item[k] = v.isoformat()
            else:
                item[k] = v
        safe.append(item)
    return safe


def run_sql_agent(
    masked_query: str,
    user: UserContext,
    masker: PIIMasker,
    llm_client: OpenRouterClient,
) -> dict[str, Any]:
    """Generate, validate, execute read-only SQL (up to 2 retries), and format response."""
    schema_text = get_schema_prompt(user.role)
    sql_prompt = (
        f"{schema_text}\n\n"
        "Trả về JSON: {\"sql\": \"SELECT ...\", \"ui_card_type\": \"INVENTORY_TABLE | PRODUCTION_STATUS | SUPPLIER_LIST\"}."
    )

    messages: list[dict[str, str]] = [
        {"role": "system", "content": sql_prompt},
        {"role": "user", "content": masked_query},
    ]

    last_error = ""
    safe_sql = ""
    card_type: Literal["INVENTORY_TABLE", "PRODUCTION_STATUS", "SUPPLIER_LIST"] = "INVENTORY_TABLE"
    rows: list[dict[str, Any]] = []
    llm_ms = 0
    sql_ms = 0
    model_used = ""
    is_fallback = False

    # Initial attempt + up to 2 retries (3 total attempts)
    for attempt in range(3):
        try:
            plan, meta = llm_client.invoke_json(messages, SQLGenerationPlan, temperature=0.0)
            llm_ms += meta.latency_ms
            model_used = meta.model_used
            is_fallback = is_fallback or meta.is_fallback
            card_type = plan.ui_card_type

            safe_sql = validate_and_clamp_sql(plan.sql, user_role=user.role, max_rows=20)
            t_sql = time.perf_counter()
            rows = execute_readonly_query(
                safe_sql,
                allowed_warehouses=user.allowed_warehouses,
                user_role=user.role,
                max_rows=20,
            )
            sql_ms += int((time.perf_counter() - t_sql) * 1000)
            last_error = ""
            break
        except (SQLGuardrailError, Exception) as exc:
            last_error = str(exc)
            if isinstance(exc, SQLGuardrailError) and "RBAC violation" in last_error:
                # Immediate security stop on RBAC column violation
                break
            if attempt < 2:
                messages.append({"role": "assistant", "content": plan.sql if "plan" in locals() else ""})
                messages.append({
                    "role": "user",
                    "content": f"Câu SQL gặp lỗi sau, hãy sửa lại đúng chuẩn PostgreSQL SELECT: {last_error}",
                })

    if last_error:
        is_rbac = "RBAC violation" in last_error
        msg = (
            "Bạn không có quyền truy cập thông tin giá vốn hoặc dữ liệu nhạy cảm này."
            if is_rbac
            else "Xin lỗi, tôi không thể truy vấn dữ liệu phù hợp từ hệ thống ERP lúc này."
        )
        return {
            "response": AssistantResponse(
                voice_summary=msg,
                text_detail=f"{msg}\n\n_(Chi tiết kiểm soát: {last_error})_" if is_rbac else msg,
                ui_card_type="NONE",
                ui_card_data=None,
            ),
            "sql_query": safe_sql or None,
            "extracted_entities": {},
            "llm_ms": llm_ms,
            "sql_ms": sql_ms,
            "model_used": model_used,
            "is_fallback": is_fallback,
            "error_flag": True,
            "error_detail": last_error,
        }

    if not rows:
        honest_msg = "Không tìm thấy dữ liệu phù hợp trong phạm vi kho bạn được phân quyền."
        return {
            "response": AssistantResponse(
                voice_summary=honest_msg,
                text_detail=honest_msg,
                ui_card_type="NONE",
                ui_card_data=None,
            ),
            "sql_query": safe_sql,
            "extracted_entities": {},
            "llm_ms": llm_ms,
            "sql_ms": sql_ms,
            "model_used": model_used,
            "is_fallback": is_fallback,
            "error_flag": False,
            "error_detail": None,
        }

    json_rows = _json_safe_rows(rows)
    masked_rows = masker.mask_rows(json_rows, mask_cost_fields=True)

    fmt_prompt = (
        "Bạn là trợ lý ERP đang đọc báo cáo trực tiếp bằng giọng nói. Dựa CHÍNH XÁC vào dữ liệu JSON dưới đây (KHÔNG bịa thêm số liệu), "
        "trả về JSON: {\"voice_summary\": \"đọc đầy đủ lần lượt từng dòng/mục có trong dữ liệu JSON (nêu đủ tên, mã, số lượng/kho hoặc thông tin liên hệ chính của từng mục, không bỏ sót dòng nào), viết liền mạch tự nhiên bằng tiếng Việt để đọc thành tiếng, tuyệt đối không dùng markdown\", "
        "\"text_detail\": \"tóm tắt Markdown rõ ràng\"}.\n"
        f"Dữ liệu: {json.dumps(masked_rows, ensure_ascii=False)}"
    )
    fmt_out, fmt_meta = llm_client.invoke_json(
        [
            {"role": "system", "content": fmt_prompt},
            {"role": "user", "content": masked_query},
        ],
        FormattedTextOutput,
        temperature=0.1,
    )
    llm_ms += fmt_meta.latency_ms
    model_used = fmt_meta.model_used
    is_fallback = is_fallback or fmt_meta.is_fallback

    unmasked_voice = masker.unmask_text(fmt_out.voice_summary)
    unmasked_detail = masker.unmask_text(fmt_out.text_detail)

    entities: dict[str, str] = {}
    first = json_rows[0]
    if "sku" in first and first["sku"]:
        entities["sku"] = str(first["sku"])
    if "lot_number" in first and first["lot_number"]:
        entities["lot_number"] = str(first["lot_number"])
    if "warehouse_code" in first and first["warehouse_code"]:
        entities["warehouse_code"] = str(first["warehouse_code"])

    return {
        "response": AssistantResponse(
            voice_summary=unmasked_voice,
            text_detail=unmasked_detail,
            ui_card_type=card_type,
            ui_card_data={"columns": list(json_rows[0].keys()), "rows": json_rows},
        ),
        "sql_query": safe_sql,
        "extracted_entities": entities,
        "llm_ms": llm_ms,
        "sql_ms": sql_ms,
        "model_used": model_used,
        "is_fallback": is_fallback,
        "error_flag": False,
        "error_detail": None,
    }
