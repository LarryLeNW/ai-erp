"""Shared Pydantic contracts between Backend Agents, API, and Zalo Mini App."""

from typing import Any, Literal
from pydantic import BaseModel, Field

UiCardType = Literal[
    "NONE",
    "INVENTORY_TABLE",
    "PRODUCTION_STATUS",
    "SUPPLIER_LIST",
    "SOP_GUIDE",
    "HITL_PRINT_CONFIRM",
]

IntentType = Literal["DATA_QUERY", "SOP_GUIDE", "ACTION_TOOL", "GENERAL"]


class AssistantResponse(BaseModel):
    """Unified structured response consumed by Zalo Mini App UI & TTS."""

    voice_summary: str = Field(..., description="Tối đa 2 câu ngắn gọn, tự nhiên, không markdown")
    text_detail: str = Field(..., description="Chi tiết dạng Markdown")
    ui_card_type: UiCardType = "NONE"
    ui_card_data: dict[str, Any] | None = None
    hitl_action_id: str | None = None
    audio_url: str | None = None
    tts_available: bool = True
    trace_id: str | None = None
