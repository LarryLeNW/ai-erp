"""Layer 7: Self-Hosted PostgreSQL Observability & User Feedback Logger."""

import logging
from typing import Literal
import uuid

from fastapi import HTTPException, status

from app.core.guardrails import PIIMasker
from app.db.erp_replica import get_rw_connection

logger = logging.getLogger(__name__)


def log_llm_trace(
    *,
    session_id: str,
    erp_user_id: int,
    user_role: str,
    intent: str | None = None,
    openrouter_model_used: str | None = None,
    is_fallback: bool = False,
    cache_hit: bool = False,
    stt_ms: int = 0,
    llm_ms: int = 0,
    sql_ms: int = 0,
    tts_ms: int = 0,
    sql_generated: str | None = None,
    error_flag: bool = False,
    error_detail: str | None = None,
) -> str:
    """Persist interaction metrics into llm_traces safely without crashing user requests."""
    trace_id = f"tr_{uuid.uuid4().hex[:16]}"
    safe_err = PIIMasker().mask_text(error_detail) if error_detail else None
    try:
        with get_rw_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO llm_traces (
                        id, session_id, erp_user_id, user_role, intent,
                        openrouter_model_used, is_fallback, cache_hit,
                        stt_ms, llm_ms, sql_ms, tts_ms,
                        sql_generated, error_flag, error_detail
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        trace_id,
                        session_id,
                        erp_user_id,
                        user_role,
                        intent,
                        openrouter_model_used or "",
                        is_fallback,
                        cache_hit,
                        stt_ms,
                        llm_ms,
                        sql_ms,
                        tts_ms,
                        sql_generated,
                        error_flag,
                        safe_err,
                    ),
                )
            conn.commit()
    except Exception as exc:
        logger.warning("Failed to persist llm_trace %s: %s", trace_id, exc)
    return trace_id


def update_trace_feedback(
    trace_id: str,
    erp_user_id: int,
    feedback: Literal["thumbs_up", "thumbs_down"],
) -> dict[str, str]:
    """Update user feedback for an owned trace_id in llm_traces."""
    with get_rw_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE llm_traces
                SET user_feedback = %s
                WHERE id = %s AND erp_user_id = %s
                RETURNING id, user_feedback
                """,
                (feedback, trace_id, erp_user_id),
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Trace not found or not owned by current user",
                )
        conn.commit()
    return {"trace_id": str(row["id"]), "user_feedback": str(row["user_feedback"])}
