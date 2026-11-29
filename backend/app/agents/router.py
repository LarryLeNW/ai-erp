"""Layer 4: Intent Router & Entity Extractor (DATA_QUERY / SOP_GUIDE / ACTION_TOOL / GENERAL)."""

import re
from pydantic import BaseModel, Field

from app.llm.openrouter_client import OpenRouterClient, OpenRouterResult
from app.schemas.response import IntentType


class RouterDecision(BaseModel):
    intent: IntentType = "GENERAL"
    sku: str | None = Field(default=None, description="Extracted SKU like SKU-001")
    lot_number: str | None = Field(default=None, description="Extracted lot number like LOT-2611-01")
    quantity: int | None = Field(default=None, description="Quantity if requesting label print")
    printer_id: str | None = Field(default=None, description="Printer ID if specified")


_SKU_RE = re.compile(r"\bSKU-\d{3,6}\b", re.IGNORECASE)
_LOT_RE = re.compile(r"\bLOT-[A-Z0-9-]+\b", re.IGNORECASE)


def _merge_entities_from_text_and_memory(
    text: str,
    decision: RouterDecision,
    last_entities: dict[str, str],
) -> RouterDecision:
    if not decision.sku:
        m = _SKU_RE.search(text)
        if m:
            decision.sku = m.group(0).upper()
        elif last_entities.get("sku"):
            decision.sku = last_entities["sku"]

    if not decision.lot_number:
        m_lot = _LOT_RE.search(text)
        if m_lot:
            decision.lot_number = m_lot.group(0).upper()
        elif last_entities.get("lot_number"):
            decision.lot_number = last_entities["lot_number"]

    if decision.intent == "ACTION_TOOL" and not decision.quantity:
        qty_m = re.search(r"(\d+)\s*(?:tem|nhãn|label|cái)", text, flags=re.IGNORECASE)
        if qty_m:
            decision.quantity = int(qty_m.group(1))

    return decision


def route_user_intent(
    masked_query: str,
    last_entities: dict[str, str],
    llm_client: OpenRouterClient,
) -> tuple[RouterDecision, OpenRouterResult | None]:
    """Classify user intent into one of 4 standardized branches and extract entities."""
    system_prompt = (
        "Bạn là bộ định tuyến ý định cho trợ lý ERP sản xuất/kho.\n"
        "Phân loại câu hỏi thành ĐÚNG 1 trong 4 intent sau:\n"
        "- DATA_QUERY: hỏi tồn kho, sản phẩm, giá vốn/giá bán, lệnh sản xuất, tiến độ, nhà cung cấp.\n"
        "- SOP_GUIDE: hỏi quy trình vận hành, hướng dẫn kiểm kê, nhập kho, ép nhựa, đóng gói, in tem.\n"
        "- ACTION_TOOL: yêu cầu thực hiện hành động in tem, xuất tem nhãn, tạo phiếu.\n"
        "- GENERAL: chào hỏi hoặc câu hỏi ngoài phạm vi ERP.\n"
        "Trả về JSON đúng schema: "
        '{"intent": "...", "sku": "SKU-... hoặc null", "lot_number": "LOT-... hoặc null", '
        '"quantity": số nguyên hoặc null, "printer_id": "PRINTER-... hoặc null"}.\n'
        f"Ngữ cảnh thực thể từ lượt trước: {last_entities}"
    )

    decision, meta = llm_client.invoke_json(
        [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": masked_query},
        ],
        RouterDecision,
        temperature=0.0,
    )
    merged = _merge_entities_from_text_and_memory(masked_query, decision, last_entities)
    return merged, meta
