"""Layer 4: RAG Agent retrieving SOP procedures from Qdrant with citations."""

import json
from typing import Any

from pydantic import BaseModel, Field

from app.core.guardrails import PIIMasker
from app.core.security import UserContext
from app.db.vector_store import search_sop
from app.llm.openrouter_client import OpenRouterClient
from app.schemas.response import AssistantResponse

SOP_MIN_SCORE = 0.32


class SopFormattedOutput(BaseModel):
    voice_summary: str = Field(..., description="1-2 câu tóm tắt ngắn gọn không markdown")
    text_detail: str = Field(..., description="Chi tiết quy trình bằng Markdown, ghi rõ tên SOP")
    steps: list[str] = Field(default_factory=list, description="Danh sách các bước thực hiện")


def run_rag_agent(
    masked_query: str,
    user: UserContext,
    masker: PIIMasker,
    llm_client: OpenRouterClient,
) -> dict[str, Any]:
    """Retrieve matching SOP chunks from Qdrant and synthesize cited response."""
    hits = search_sop(masked_query, department=user.department, limit=3)
    relevant = [h for h in hits if h["score"] >= SOP_MIN_SCORE]
    if not relevant:
        # Retry across all departments if department-filtered search yielded nothing
        hits_all = search_sop(masked_query, department=None, limit=3)
        relevant = [h for h in hits_all if h["score"] >= SOP_MIN_SCORE]

    if not relevant:
        msg = "Không tìm thấy tài liệu quy trình SOP phù hợp trong hệ thống."
        return {
            "response": AssistantResponse(
                voice_summary=msg,
                text_detail=msg,
                ui_card_type="NONE",
                ui_card_data=None,
            ),
            "llm_ms": 0,
            "model_used": "",
            "is_fallback": False,
        }

    masked_hits = masker.mask_rows(relevant, mask_cost_fields=False)
    prompt = (
        "Bạn là chuyên gia SOP nhà máy. Chỉ dựa vào các đoạn SOP dưới đây, hãy trả lời ngắn gọn, "
        "trích dẫn ĐÚNG tên tài liệu SOP (`doc_name`). Trả về JSON: "
        '{"voice_summary": "...", "text_detail": "...", "steps": ["Bước 1...", "Bước 2..."]}.\n'
        f"Tài liệu SOP: {json.dumps(masked_hits, ensure_ascii=False)}"
    )
    out, meta = llm_client.invoke_json(
        [
            {"role": "system", "content": prompt},
            {"role": "user", "content": masked_query},
        ],
        SopFormattedOutput,
        temperature=0.1,
    )

    sources = [
        {"doc_name": h["doc_name"], "section": h["section"], "score": h["score"]}
        for h in relevant
    ]
    return {
        "response": AssistantResponse(
            voice_summary=masker.unmask_text(out.voice_summary),
            text_detail=masker.unmask_text(out.text_detail),
            ui_card_type="SOP_GUIDE",
            ui_card_data={"sources": sources, "steps": [masker.unmask_text(s) for s in out.steps]},
        ),
        "llm_ms": meta.latency_ms,
        "model_used": meta.model_used,
        "is_fallback": meta.is_fallback,
    }
