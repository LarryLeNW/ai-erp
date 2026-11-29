"""Layer 4: LangGraph Orchestrator with Redis Session Memory & PII Masking."""

from datetime import datetime, timedelta, timezone
import json
import re
from typing import Any, TypedDict

from langgraph.graph import END, StateGraph

from app.agents.action_agent import prepare_print_label
from app.agents.rag_agent import run_rag_agent
from app.agents.router import route_user_intent
from app.agents.sql_agent import run_sql_agent
from app.core.guardrails import PIIMasker
from app.core.security import UserContext
from app.db.redis_client import get_redis_client
from app.llm.openrouter_client import OpenRouterClient
from app.schemas.response import AssistantResponse, IntentType

SESSION_TTL_SECONDS = 3600


class AgentState(TypedDict, total=False):
    session_id: str
    user: UserContext
    raw_query: str
    qr_code: str | None
    masked_query: str
    masker: PIIMasker
    llm_client: OpenRouterClient
    messages: list[dict[str, str]]
    last_entities: dict[str, str]
    intent: IntentType
    extracted_sku: str | None
    extracted_lot: str | None
    extracted_quantity: int | None
    extracted_printer: str | None
    sql_query: str | None
    tool_payload: dict[str, Any] | None
    response: AssistantResponse
    model_used: str
    is_fallback: bool
    cache_hit: bool
    llm_ms: int
    sql_ms: int
    error_flag: bool
    error_detail: str | None


def _session_redis_key(erp_user_id: int, session_id: str) -> str:
    return f"session:{erp_user_id}:{session_id}"


def _parse_qr_entities(qr_code: str | None) -> dict[str, str]:
    if not qr_code:
        return {}
    entities: dict[str, str] = {}
    sku_m = re.search(r"SKU-\d{3,6}", qr_code, flags=re.IGNORECASE)
    lot_m = re.search(r"LOT-[A-Z0-9-]+", qr_code, flags=re.IGNORECASE)
    if sku_m:
        entities["sku"] = sku_m.group(0).upper()
    if lot_m:
        entities["lot_number"] = lot_m.group(0).upper()
    return entities


def _load_memory_node(state: AgentState) -> AgentState:
    user = state["user"]
    session_id = state["session_id"]
    redis_cli = get_redis_client()
    raw = redis_cli.get(_session_redis_key(user.erp_user_id, session_id))
    mem = json.loads(raw) if raw else {"messages": [], "last_entities": {}}

    last_entities = dict(mem.get("last_entities") or {})
    qr_entities = _parse_qr_entities(state.get("qr_code"))
    last_entities.update(qr_entities)

    query_text = state["raw_query"].strip()
    if state.get("qr_code") and state["qr_code"] not in query_text:
        query_text = f"{query_text} (Mã QR quét được: {state['qr_code']})"

    masker = PIIMasker()
    masked_query = masker.mask_text(query_text)

    return {
        "messages": list(mem.get("messages") or [])[-8:],
        "last_entities": last_entities,
        "masker": masker,
        "masked_query": masked_query,
        "llm_ms": 0,
        "sql_ms": 0,
        "is_fallback": False,
        "cache_hit": False,
        "error_flag": False,
        "error_detail": None,
        "model_used": "",
        "sql_query": None,
        "tool_payload": None,
    }


def _route_intent_node(state: AgentState) -> AgentState:
    llm_client = state["llm_client"]
    decision, meta = route_user_intent(
        state["masked_query"],
        state.get("last_entities") or {},
        llm_client,
    )
    return {
        "intent": decision.intent,
        "extracted_sku": decision.sku,
        "extracted_lot": decision.lot_number,
        "extracted_quantity": decision.quantity,
        "extracted_printer": decision.printer_id,
        "llm_ms": state.get("llm_ms", 0) + (meta.latency_ms if meta else 0),
        "model_used": meta.model_used if meta else "",
        "is_fallback": state.get("is_fallback", False) or (meta.is_fallback if meta else False),
    }


def _sql_node(state: AgentState) -> AgentState:
    out = run_sql_agent(
        state["masked_query"],
        state["user"],
        state["masker"],
        state["llm_client"],
    )
    entities = dict(state.get("last_entities") or {})
    entities.update(out.get("extracted_entities") or {})
    return {
        "response": out["response"],
        "sql_query": out.get("sql_query"),
        "last_entities": entities,
        "llm_ms": state.get("llm_ms", 0) + out.get("llm_ms", 0),
        "sql_ms": state.get("sql_ms", 0) + out.get("sql_ms", 0),
        "model_used": out.get("model_used") or state.get("model_used", ""),
        "is_fallback": state.get("is_fallback", False) or out.get("is_fallback", False),
        "error_flag": out.get("error_flag", False),
        "error_detail": out.get("error_detail"),
    }


def _rag_node(state: AgentState) -> AgentState:
    out = run_rag_agent(
        state["masked_query"],
        state["user"],
        state["masker"],
        state["llm_client"],
    )
    return {
        "response": out["response"],
        "llm_ms": state.get("llm_ms", 0) + out.get("llm_ms", 0),
        "model_used": out.get("model_used") or state.get("model_used", ""),
        "is_fallback": state.get("is_fallback", False) or out.get("is_fallback", False),
    }


def _action_node(state: AgentState) -> AgentState:
    out = prepare_print_label(
        sku=state.get("extracted_sku"),
        lot_number=state.get("extracted_lot"),
        quantity=state.get("extracted_quantity"),
        printer_id=state.get("extracted_printer"),
        user=state["user"],
    )
    entities = dict(state.get("last_entities") or {})
    if state.get("extracted_sku"):
        entities["sku"] = state["extracted_sku"]
    if state.get("extracted_lot"):
        entities["lot_number"] = state["extracted_lot"]
    return {
        "response": out["response"],
        "tool_payload": out.get("tool_payload"),
        "last_entities": entities,
    }


def _general_node(state: AgentState) -> AgentState:
    user = state["user"]
    masker = state["masker"]
    llm_client = state["llm_client"]
    fallback_msg = (
        f"Xin chào {user.full_name}. Tôi có thể giúp bạn tra cứu tồn kho, tiến độ sản xuất, "
        "hướng dẫn quy trình SOP hoặc chuẩn bị lệnh in tem mã vạch."
    )

    vn_tz = timezone(timedelta(hours=7))
    now_vn = datetime.now(vn_tz)
    weekday_vi = ["Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ Nhật"][now_vn.weekday()]
    now_label = f"{weekday_vi}, ngày {now_vn.strftime('%d/%m/%Y')}, {now_vn.strftime('%H:%M')} (giờ Việt Nam UTC+7)"

    chat_messages: list[dict[str, str]] = [
        {
            "role": "system",
            "content": (
                f"Bạn là trợ lý Robot 3D thân thiện, thông minh đang trò chuyện trực tiếp bằng giọng nói với {user.full_name} ({user.role}).\n"
                f"Thời gian thực tế hiện tại là: {now_label}.\n"
                "Hãy trả lời tự nhiên, hữu ích và ngắn gọn (1-3 câu tiếng Việt, không dùng markdown hay ký tự đặc biệt) cho mọi câu hỏi giao tiếp hoặc kiến thức chung.\n"
                "Tuyệt đối không bịa đặt số liệu tồn kho, sản xuất hay dữ liệu ERP nội bộ nếu không có kết quả truy vấn."
            ),
        }
    ]
    for prev_msg in (state.get("messages") or [])[-6:]:
        role = prev_msg.get("role", "user")
        content = prev_msg.get("content", "")
        if role in ("user", "assistant") and content:
            chat_messages.append({"role": role, "content": masker.mask_text(content)})
    chat_messages.append({"role": "user", "content": state["masked_query"]})

    try:
        res = llm_client.invoke(chat_messages, temperature=0.5)
        raw_reply = (res.content or "").strip()
        if raw_reply.startswith("{") and '"intent"' in raw_reply:
            reply_text = fallback_msg
        else:
            reply_text = masker.unmask_text(raw_reply) or fallback_msg
        return {
            "response": AssistantResponse(
                voice_summary=reply_text,
                text_detail=reply_text,
                ui_card_type="NONE",
            ),
            "llm_ms": state.get("llm_ms", 0) + res.latency_ms,
            "model_used": res.model_used or state.get("model_used", ""),
            "is_fallback": state.get("is_fallback", False) or res.is_fallback,
        }
    except Exception:
        return {
            "response": AssistantResponse(
                voice_summary=fallback_msg,
                text_detail=fallback_msg,
                ui_card_type="NONE",
            )
        }


def _save_memory_node(state: AgentState) -> AgentState:
    user = state["user"]
    session_id = state["session_id"]
    resp = state["response"]
    messages = list(state.get("messages") or [])
    messages.append({"role": "user", "content": state["raw_query"]})
    messages.append({"role": "assistant", "content": resp.voice_summary})
    messages = messages[-8:]

    payload = {
        "messages": messages,
        "last_entities": state.get("last_entities") or {},
    }
    get_redis_client().setex(
        _session_redis_key(user.erp_user_id, session_id),
        SESSION_TTL_SECONDS,
        json.dumps(payload, ensure_ascii=False),
    )
    return {}


def _branch_by_intent(state: AgentState) -> str:
    intent = state.get("intent", "GENERAL")
    if intent == "DATA_QUERY":
        return "sql_node"
    if intent == "SOP_GUIDE":
        return "rag_node"
    if intent == "ACTION_TOOL":
        return "action_node"
    return "general_node"


def build_assistant_graph():
    """Compile LangGraph StateGraph for ERP assistant orchestration."""
    graph = StateGraph(AgentState)
    graph.add_node("load_memory", _load_memory_node)
    graph.add_node("route_intent", _route_intent_node)
    graph.add_node("sql_node", _sql_node)
    graph.add_node("rag_node", _rag_node)
    graph.add_node("action_node", _action_node)
    graph.add_node("general_node", _general_node)
    graph.add_node("save_memory", _save_memory_node)

    graph.set_entry_point("load_memory")
    graph.add_edge("load_memory", "route_intent")
    graph.add_conditional_edges(
        "route_intent",
        _branch_by_intent,
        {
            "sql_node": "sql_node",
            "rag_node": "rag_node",
            "action_node": "action_node",
            "general_node": "general_node",
        },
    )
    graph.add_edge("sql_node", "save_memory")
    graph.add_edge("rag_node", "save_memory")
    graph.add_edge("action_node", "save_memory")
    graph.add_edge("general_node", "save_memory")
    graph.add_edge("save_memory", END)
    return graph.compile()


assistant_graph = build_assistant_graph()


def run_assistant_turn(
    user: UserContext,
    message: str,
    session_id: str = "default",
    qr_code: str | None = None,
    llm_client: OpenRouterClient | None = None,
) -> AgentState:
    """Execute one full LangGraph orchestration turn."""
    client = llm_client or OpenRouterClient()
    return assistant_graph.invoke({
        "user": user,
        "raw_query": message,
        "session_id": session_id,
        "qr_code": qr_code,
        "llm_client": client,
    })
