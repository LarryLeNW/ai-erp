"""FastAPI entry point for the ERP Zalo Mini App AI Assistant."""

import asyncio
import base64
from contextlib import asynccontextmanager
import json
from typing import Literal

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Response, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from qdrant_client import QdrantClient

from app.agents.graph import run_assistant_turn
from app.core.config import get_settings
from app.core.security import (
    LinkErpRequest,
    TokenResponse,
    UserContext,
    WebLoginRequest,
    decode_access_token,
    get_current_user,
    link_zalo_to_erp,
    login_web_erp,
)
from app.db.erp_replica import check_postgres_health
from app.db.redis_client import check_redis_health
from app.evals.logger import log_llm_trace, update_trace_feedback
from app.integrations.alert_worker import (
    alert_manager,
    alert_worker_loop,
    filter_alerts_for_user,
    scan_operational_alerts,
)
from app.integrations.erp_api import cancel_print_action, confirm_print_action
from app.schemas.response import AssistantResponse
from app.speech.stt_service import transcribe_audio_bytes
from app.speech.tts_service import get_cached_tts_audio, synthesize_speech, synthesize_speech_with_bytes


@asynccontextmanager
async def lifespan(_app: FastAPI):
    worker_task = asyncio.create_task(alert_worker_loop())
    try:
        yield
    finally:
        worker_task.cancel()


app = FastAPI(
    title="ERP Zalo Mini App AI Assistant",
    version="0.5.0",
    description="7-Layer 0-cost OpenRouter + CPU-only Open-Source AI Assistant for ERP",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)
    session_id: str = Field(default="default", min_length=1, max_length=128)
    qr_code: str | None = Field(default=None, max_length=256)


class VoiceChatResponse(BaseModel):
    transcript: str
    stt_ms: int
    response: AssistantResponse


class FeedbackRequest(BaseModel):
    trace_id: str = Field(..., min_length=1, max_length=64)
    feedback: Literal["thumbs_up", "thumbs_down"]


@app.get("/health")
def health_check() -> dict[str, object]:
    """Verify PostgreSQL (ro & rw), Redis, and Qdrant connectivity."""
    settings = get_settings()
    status: dict[str, object] = {"status": "ok", "services": {}}
    services: dict[str, str] = {}

    try:
        services.update(check_postgres_health())
    except Exception as exc:
        services["postgres"] = f"error: {exc}"
        status["status"] = "degraded"

    try:
        services["redis"] = check_redis_health()
    except Exception as exc:
        services["redis"] = f"error: {exc}"
        status["status"] = "degraded"

    try:
        qdrant = QdrantClient(url=settings.qdrant_url, timeout=3.0)
        qdrant.get_collections()
        services["qdrant"] = "ok"
    except Exception as exc:
        services["qdrant"] = f"error: {exc}"
        status["status"] = "degraded"

    status["services"] = services
    if status["status"] != "ok":
        raise HTTPException(status_code=503, detail=status)
    return status


@app.post("/api/auth/link-erp", response_model=TokenResponse)
async def auth_link_erp(req: LinkErpRequest) -> TokenResponse:
    """Link Zalo Mini App user ID with internal ERP employee account and issue JWT."""
    return await link_zalo_to_erp(req)


@app.post("/api/auth/login", response_model=TokenResponse)
def auth_web_login(req: WebLoginRequest) -> TokenResponse:
    """Standalone Web login using ERP employee credentials without Zalo token."""
    return login_web_erp(req)


@app.get("/api/auth/me", response_model=UserContext)
def auth_me(user: UserContext = Depends(get_current_user)) -> UserContext:
    """Return current authenticated ERP user context from JWT."""
    return user


@app.post("/api/speech/stt")
async def speech_to_text(
    file: UploadFile = File(...),
    _user: UserContext = Depends(get_current_user),
) -> dict[str, object]:
    """Transcribe Vietnamese audio upload on CPU via faster-whisper."""
    audio_bytes = await file.read()
    text, stt_ms = transcribe_audio_bytes(audio_bytes, filename=file.filename or "audio.webm")
    return {"text": text, "stt_ms": stt_ms}


class TtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=500)


@app.post("/api/speech/tts")
async def text_to_speech(
    req: TtsRequest,
    _user: UserContext = Depends(get_current_user),
) -> dict[str, object]:
    """Synthesize Vietnamese voice audio via local Piper TTS (no LLM call)."""
    audio_url, audio_b64, tts_ms, available = await synthesize_speech_with_bytes(req.text)
    return {
        "audio_url": audio_url,
        "audio_base64": audio_b64,
        "tts_ms": tts_ms,
        "tts_available": available,
    }


@app.get("/api/tts/{audio_id}.mp3")
def serve_tts_audio(audio_id: str) -> Response:
    """Serve synthesized TTS audio MP3 for stable playback in Zalo Mini App WebView."""
    audio_bytes = get_cached_tts_audio(audio_id)
    if not audio_bytes:
        raise HTTPException(status_code=404, detail="TTS audio expired or not found")
    return Response(content=audio_bytes, media_type="audio/mpeg")


async def _run_turn_or_http_error(
    user: UserContext,
    message: str,
    session_id: str,
    qr_code: str | None,
) -> dict:
    """Run LangGraph turn off-loop and translate upstream LLM failures into JSON errors."""
    try:
        return await asyncio.to_thread(
            run_assistant_turn,
            user,
            message,
            session_id,
            qr_code,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Lỗi kết nối mô hình AI: {exc}") from exc


@app.post("/api/chat", response_model=AssistantResponse)
async def chat_text(
    req: ChatRequest,
    user: UserContext = Depends(get_current_user),
) -> AssistantResponse:
    """Process text/QR query via LangGraph, synthesize voice summary, and log trace."""
    state = await _run_turn_or_http_error(
        user=user,
        message=req.message,
        session_id=req.session_id,
        qr_code=req.qr_code,
    )
    resp = state["response"]
    audio_url, tts_ms, tts_ok = await synthesize_speech(resp.voice_summary)
    resp.audio_url = audio_url
    resp.tts_available = tts_ok
    resp.trace_id = _log_turn_trace(
        session_id=req.session_id,
        user=user,
        state=state,
        stt_ms=0,
        tts_ms=tts_ms,
    )
    return resp


@app.post("/api/chat/voice", response_model=VoiceChatResponse)
async def chat_voice(
    file: UploadFile = File(...),
    session_id: str = Form(default="default"),
    qr_code: str | None = Form(default=None),
    user: UserContext = Depends(get_current_user),
) -> VoiceChatResponse:
    """Process voice recording via STT -> LangGraph -> TTS and log trace."""
    audio_bytes = await file.read()
    transcript, stt_ms = await asyncio.to_thread(
        transcribe_audio_bytes,
        audio_bytes,
        file.filename or "audio.webm",
    )
    if not transcript:
        raise HTTPException(status_code=400, detail="Không nhận diện được giọng nói, vui lòng thử lại")

    state = await _run_turn_or_http_error(
        user=user,
        message=transcript,
        session_id=session_id,
        qr_code=qr_code,
    )
    resp = state["response"]
    audio_url, tts_ms, tts_ok = await synthesize_speech(resp.voice_summary)
    resp.audio_url = audio_url
    resp.tts_available = tts_ok
    resp.trace_id = _log_turn_trace(
        session_id=session_id,
        user=user,
        state=state,
        stt_ms=stt_ms,
        tts_ms=tts_ms,
    )
    return VoiceChatResponse(transcript=transcript, stt_ms=stt_ms, response=resp)


def _log_turn_trace(
    *,
    session_id: str,
    user: UserContext,
    state: dict,
    stt_ms: int = 0,
    tts_ms: int = 0,
) -> str:
    """Persist interaction trace metrics for a completed assistant turn."""
    return log_llm_trace(
        session_id=session_id,
        erp_user_id=user.erp_user_id,
        user_role=user.role,
        intent=state.get("intent"),
        openrouter_model_used=state.get("model_used"),
        is_fallback=bool(state.get("is_fallback", False)),
        cache_hit=bool(state.get("cache_hit", False)),
        stt_ms=stt_ms,
        llm_ms=int(state.get("llm_ms", 0)),
        sql_ms=int(state.get("sql_ms", 0)),
        tts_ms=tts_ms,
        sql_generated=state.get("sql_query"),
        error_flag=bool(state.get("error_flag", False)),
        error_detail=state.get("error_detail"),
    )


@app.websocket("/ws/chat")
async def websocket_chat(
    websocket: WebSocket,
    token: str = Query(...),
) -> None:
    """Realtime text/audio chat over WebSocket authenticated via JWT query parameter."""
    try:
        user = decode_access_token(token)
    except HTTPException:
        await websocket.close(code=4401)
        return

    await websocket.accept()
    try:
        while True:
            raw_msg = await websocket.receive_text()
            payload = json.loads(raw_msg)
            msg_type = payload.get("type", "text")
            session_id = payload.get("session_id", "default")
            qr_code = payload.get("qr_code")
            request_id = payload.get("request_id")
            progressive = bool(payload.get("progressive", False))
            transcript = ""
            stt_ms = 0

            if msg_type == "audio":
                audio_b64 = payload.get("audio_base64", "")
                filename = payload.get("filename", "audio.webm")
                audio_bytes = base64.b64decode(audio_b64)
                try:
                    transcript, stt_ms = await asyncio.to_thread(
                        transcribe_audio_bytes,
                        audio_bytes,
                        filename,
                    )
                except Exception as exc:
                    await websocket.send_json({
                        "type": "error",
                        "request_id": request_id,
                        "error": f"Lỗi nhận diện giọng nói: {exc}",
                    })
                    continue
                user_text = transcript
            else:
                user_text = str(payload.get("message", "")).strip()
                transcript = user_text

            if not user_text:
                await websocket.send_json({
                    "type": "error",
                    "request_id": request_id,
                    "error": "Không nhận diện được giọng nói, vui lòng thử lại",
                })
                continue

            if progressive:
                await websocket.send_json({
                    "type": "transcript",
                    "request_id": request_id,
                    "transcript": transcript,
                    "stt_ms": stt_ms,
                })

            try:
                state = await asyncio.to_thread(
                    run_assistant_turn,
                    user,
                    user_text,
                    session_id,
                    qr_code,
                )
            except Exception as exc:
                await websocket.send_json({
                    "type": "error",
                    "request_id": request_id,
                    "error": f"Lỗi kết nối mô hình AI: {exc}",
                })
                continue

            resp = state["response"]
            if progressive:
                await websocket.send_json({
                    "type": "assistant_text",
                    "request_id": request_id,
                    "transcript": transcript,
                    "response": resp.model_dump(),
                })

            audio_url, audio_b64, tts_ms, tts_ok = await synthesize_speech_with_bytes(resp.voice_summary)
            resp.audio_url = audio_url
            resp.tts_available = tts_ok
            resp.trace_id = _log_turn_trace(
                session_id=session_id,
                user=user,
                state=state,
                stt_ms=stt_ms,
                tts_ms=tts_ms,
            )

            if progressive:
                await websocket.send_json({
                    "type": "tts_audio",
                    "request_id": request_id,
                    "trace_id": resp.trace_id,
                    "audio_url": audio_url,
                    "audio_base64": audio_b64,
                    "tts_available": tts_ok,
                    "voice_summary": resp.voice_summary,
                })
            else:
                await websocket.send_json({
                    "transcript": transcript,
                    "response": resp.model_dump(),
                })
    except WebSocketDisconnect:
        return


@app.post("/api/feedback")
def submit_feedback(
    req: FeedbackRequest,
    user: UserContext = Depends(get_current_user),
) -> dict[str, str]:
    """Update thumbs_up/thumbs_down user feedback in llm_traces."""
    return update_trace_feedback(req.trace_id, user.erp_user_id, req.feedback)


@app.post("/api/actions/{hitl_action_id}/confirm")
def confirm_hitl_action(
    hitl_action_id: str,
    user: UserContext = Depends(get_current_user),
) -> dict[str, object]:
    """Confirm pending HITL action and execute print job once."""
    return confirm_print_action(hitl_action_id, user)


@app.post("/api/actions/{hitl_action_id}/cancel")
def cancel_hitl_action(
    hitl_action_id: str,
    user: UserContext = Depends(get_current_user),
) -> dict[str, object]:
    """Cancel pending HITL action."""
    return cancel_print_action(hitl_action_id, user)


@app.get("/api/alerts")
def get_active_alerts(
    user: UserContext = Depends(get_current_user),
) -> dict[str, object]:
    """Return current warehouse/department-scoped operational alerts."""
    alerts = scan_operational_alerts()
    scoped = filter_alerts_for_user(alerts, user, deduplicate=False)
    return {"alerts": scoped}


@app.websocket("/ws/alerts")
async def websocket_alerts(
    websocket: WebSocket,
    token: str = Query(...),
) -> None:
    """Push realtime in-app operational alerts over WebSocket (replaces Zalo OA/ZNS)."""
    try:
        user = decode_access_token(token)
    except HTTPException:
        await websocket.close(code=4401)
        return

    await alert_manager.connect(websocket, user)
    try:
        initial = filter_alerts_for_user(scan_operational_alerts(), user, deduplicate=True)
        if initial:
            await websocket.send_json({"type": "ALERTS_BATCH", "alerts": initial})
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        alert_manager.disconnect(websocket)

