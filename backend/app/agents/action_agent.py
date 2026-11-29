"""Layer 4 & 5: Action Agent creating Redis HITL drafts without direct ERP/print execution."""

from typing import Any
import uuid

from app.core.guardrails import validate_and_clamp_sql
from app.core.security import UserContext
from app.db.erp_replica import execute_readonly_query
from app.integrations.erp_api import save_hitl_draft
from app.schemas.response import AssistantResponse


def prepare_print_label(
    sku: str | None,
    lot_number: str | None,
    quantity: int | None,
    printer_id: str | None,
    user: UserContext,
) -> dict[str, Any]:
    """Validate print parameters, create PENDING_CONFIRM draft in Redis, and return HITL card."""
    if not sku:
        msg = "Vui lòng cho biết mã sản phẩm (SKU) cần in tem hoặc quét mã QR trước."
        return {
            "response": AssistantResponse(voice_summary=msg, text_detail=msg, ui_card_type="NONE"),
            "tool_payload": None,
        }

    clean_sku = sku.strip().upper()
    qty = int(quantity) if quantity and quantity > 0 else 1
    if qty > 10000:
        msg = "Số lượng in tối đa mỗi lần là 10.000 tem."
        return {
            "response": AssistantResponse(voice_summary=msg, text_detail=msg, ui_card_type="NONE"),
            "tool_payload": None,
        }

    # Verify SKU exists using strictly read-only replica
    sku_escaped = clean_sku.replace("'", "''")
    check_sql = validate_and_clamp_sql(
        f"SELECT p.sku, p.name, i.lot_number FROM products p "
        f"LEFT JOIN inventory i ON i.product_id = p.id "
        f"WHERE UPPER(p.sku) = '{sku_escaped}' LIMIT 1",
        user_role=user.role,
    )
    rows = execute_readonly_query(
        check_sql,
        allowed_warehouses=user.allowed_warehouses,
        user_role=user.role,
        max_rows=1,
    )
    if not rows:
        msg = f"Không tìm thấy mã sản phẩm {clean_sku} trong hệ thống."
        return {
            "response": AssistantResponse(voice_summary=msg, text_detail=msg, ui_card_type="NONE"),
            "tool_payload": None,
        }

    product_name = rows[0]["name"]
    resolved_lot = (lot_number or rows[0].get("lot_number") or "LOT-DEFAULT").strip().upper()
    resolved_printer = (printer_id or "PRINTER-ZPL-01").strip().upper()
    hitl_action_id = f"hitl_{uuid.uuid4().hex[:12]}"

    draft_payload = {
        "hitl_action_id": hitl_action_id,
        "owner_user_id": user.erp_user_id,
        "status": "PENDING_CONFIRM",
        "sku": clean_sku,
        "product_name": product_name,
        "lot_number": resolved_lot,
        "quantity": qty,
        "printer_id": resolved_printer,
    }
    save_hitl_draft(draft_payload)

    voice = f"Đã chuẩn bị lệnh in {qty} tem cho mã {clean_sku}, lô {resolved_lot}. Vui lòng bấm xác nhận trên màn hình."
    detail = (
        f"### Xác nhận In Tem Nhãn\n"
        f"- **Mã SP:** `{clean_sku}` ({product_name})\n"
        f"- **Số lô:** `{resolved_lot}`\n"
        f"- **Số lượng:** **{qty} tem**\n"
        f"- **Máy in:** `{resolved_printer}`\n\n"
        f"Vui lòng bấm **Xác nhận In** để gửi lệnh xuống máy in."
    )
    return {
        "response": AssistantResponse(
            voice_summary=voice,
            text_detail=detail,
            ui_card_type="HITL_PRINT_CONFIRM",
            ui_card_data={
                "hitl_action_id": hitl_action_id,
                "sku": clean_sku,
                "product_name": product_name,
                "lot_number": resolved_lot,
                "quantity": qty,
                "printer_id": resolved_printer,
                "status": "PENDING_CONFIRM",
            },
            hitl_action_id=hitl_action_id,
        ),
        "tool_payload": draft_payload,
    }
