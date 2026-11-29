"""Layer 3: Vietnamese Text-to-Speech via Local CPU Piper TTS (fast, consistent) with edge-tts & espeak-ng fallback."""

import asyncio
import base64
from functools import lru_cache
import hashlib
import io
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time
import uuid
import wave

import edge_tts

from app.core.config import get_settings
from app.db.redis_client import get_redis_client

logger = logging.getLogger(__name__)
TTS_CACHE_TTL_SECONDS = 300
TTS_TEXT_CACHE_TTL_SECONDS = 3600


def strip_markdown_for_tts(text: str) -> str:
    """Clean markdown symbols so TTS reads naturally without spelling punctuation."""
    cleaned = re.sub(r"\[([^\]]+)\]\([^\)]+\)", r"\1", text)
    cleaned = re.sub(r"[#*_`~>|]", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned.strip()


def _normalize_for_vietnamese_piper(text: str) -> str:
    """Expand common ERP warehouse/SKU codes so Vietnamese Piper pronounces them clearly."""
    replacements = {
        r"\bWH-HCM\b": "kho Hồ Chí Minh",
        r"\bWH-BD\b": "kho Bình Dương",
        r"\bWH-DN\b": "kho Đồng Nai",
        r"\bERP\b": "E R P",
        r"\bSOP\b": "S O P",
    }
    out = text
    for pattern, repl in replacements.items():
        out = re.sub(pattern, repl, out, flags=re.IGNORECASE)
    out = re.sub(r"\bSKU-0*(\d+)\b", r"mã hàng \1", out, flags=re.IGNORECASE)
    out = re.sub(r"\bLOT-([A-Z0-9-]+)\b", r"lô \1", out, flags=re.IGNORECASE)
    return out


@lru_cache(maxsize=2)
def _get_piper_voice(model_path: str):
    """Load and cache local Piper ONNX voice model in memory."""
    from piper.voice import PiperVoice

    return PiperVoice.load(model_path)


def _wav_bytes_to_mp3(wav_bytes: bytes) -> bytes | None:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return None
    proc = subprocess.run(
        [ffmpeg_bin, "-y", "-f", "wav", "-i", "pipe:0", "-f", "mp3", "pipe:1"],
        input=wav_bytes,
        capture_output=True,
        timeout=10,
    )
    if proc.returncode == 0 and proc.stdout:
        return proc.stdout
    return None


def _piper_tts_bytes(text: str) -> bytes | None:
    """Synthesize speech in-process via local CPU Piper neural model (~200ms)."""
    settings = get_settings()
    model_path = (os.environ.get("PIPER_MODEL_PATH") or settings.piper_model_path).strip()
    if not model_path or not os.path.exists(model_path):
        return None

    try:
        voice = _get_piper_voice(model_path)
        spoken_text = _normalize_for_vietnamese_piper(text)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            voice.synthesize_wav(spoken_text, wf)
        wav_bytes = buf.getvalue()
        return _wav_bytes_to_mp3(wav_bytes) or wav_bytes
    except Exception as exc:
        logger.warning("In-process Piper TTS failed: %s", exc)
        return None


async def _edge_tts_once(text: str, voice: str) -> bytes:
    communicate = edge_tts.Communicate(text=text, voice=voice)
    chunks: list[bytes] = []
    async for msg in communicate.stream():
        if msg["type"] == "audio":
            chunks.append(msg["data"])
    audio_bytes = b"".join(chunks)
    if not audio_bytes:
        raise RuntimeError("edge-tts returned empty audio stream")
    return audio_bytes


async def _edge_tts_to_bytes(text: str, voice: str) -> bytes:
    """Call edge-tts with short retries using the exact configured voice."""
    voices_to_try = [voice, voice]
    last_exc: Exception | None = None
    for idx, target_voice in enumerate(voices_to_try):
        try:
            return await asyncio.wait_for(_edge_tts_once(text, target_voice), timeout=6.0)
        except Exception as exc:
            last_exc = exc
            logger.warning(
                "edge-tts attempt %d (%s) failed: %s: %s",
                idx + 1,
                target_voice,
                type(exc).__name__,
                exc,
            )
            await asyncio.sleep(0.3 * (idx + 1))
    raise RuntimeError(f"edge-tts failed after retries: {type(last_exc).__name__}: {last_exc}")


def _piper_or_espeak_fallback(text: str, *, piper_only: bool = False) -> bytes | None:
    """Offline CPU synthesis: Piper neural voice first, optional espeak-ng fallback."""
    piper_audio = _piper_tts_bytes(text)
    if piper_audio:
        return piper_audio
    if piper_only:
        return None

    espeak_bin = shutil.which("espeak-ng")
    ffmpeg_bin = shutil.which("ffmpeg")
    if espeak_bin and ffmpeg_bin:
        w_fd, wav_path = tempfile.mkstemp(suffix=".wav")
        m_fd, mp3_path = tempfile.mkstemp(suffix=".mp3")
        os.close(w_fd)
        os.close(m_fd)
        try:
            p1 = subprocess.run(
                [espeak_bin, "-v", "vi", "-s", "150", "-w", wav_path, text],
                capture_output=True,
                timeout=10,
            )
            if p1.returncode == 0 and os.path.exists(wav_path):
                p2 = subprocess.run(
                    [ffmpeg_bin, "-y", "-i", wav_path, "-f", "mp3", mp3_path],
                    capture_output=True,
                    timeout=10,
                )
                if p2.returncode == 0 and os.path.exists(mp3_path):
                    with open(mp3_path, "rb") as f:
                        return f.read()
        except Exception as exc:
            logger.warning("espeak-ng fallback failed: %s", exc)
        finally:
            for p in (wav_path, mp3_path):
                if os.path.exists(p):
                    os.remove(p)

    return None


async def synthesize_speech_with_bytes(
    text: str,
    voice: str | None = None,
) -> tuple[str | None, str | None, int, bool]:
    """Synthesize speech MP3, cache in Redis, and return (audio_url, audio_base64, tts_ms, available)."""
    clean_text = strip_markdown_for_tts(text)
    if not clean_text:
        return None, None, 0, False

    settings = get_settings()
    target_voice = voice or settings.tts_voice
    engine = settings.tts_engine.strip().lower()
    t0 = time.perf_counter()
    audio_bytes: bytes | None = None
    used_neural_voice = False

    cache_ns = f"{engine}:{target_voice}:{clean_text}"
    text_hash = hashlib.sha256(cache_ns.encode("utf-8")).hexdigest()[:24]
    text_cache_key = f"tts_phrase:{text_hash}"
    if engine != "piper":
        try:
            cached_b64 = get_redis_client().get(text_cache_key)
            if cached_b64:
                audio_bytes = base64.b64decode(cached_b64)
                used_neural_voice = True
        except Exception:
            pass

    if audio_bytes is None:
        if engine == "piper":
            audio_bytes = await asyncio.to_thread(_piper_or_espeak_fallback, clean_text, piper_only=True)
            if audio_bytes:
                used_neural_voice = True

        if audio_bytes is None:
            try:
                audio_bytes = await _edge_tts_to_bytes(clean_text, target_voice)
                used_neural_voice = True
            except Exception as exc:
                logger.warning("edge-tts failed (%s); attempting offline CPU fallback", exc)
                audio_bytes = await asyncio.to_thread(_piper_or_espeak_fallback, clean_text)

    tts_ms = int((time.perf_counter() - t0) * 1000)
    if not audio_bytes:
        return None, None, tts_ms, False

    audio_id = uuid.uuid4().hex
    try:
        b64_payload = base64.b64encode(audio_bytes).decode("ascii")
        redis_cli = get_redis_client()
        redis_cli.setex(f"tts:{audio_id}", TTS_CACHE_TTL_SECONDS, b64_payload)
        if used_neural_voice and engine != "piper":
            redis_cli.setex(text_cache_key, TTS_TEXT_CACHE_TTL_SECONDS, b64_payload)
        return f"/api/tts/{audio_id}.mp3", b64_payload, tts_ms, True
    except Exception as exc:
        logger.warning("Failed storing TTS audio in Redis: %s", exc)
        return None, None, tts_ms, False


async def synthesize_speech(
    text: str,
    voice: str | None = None,
) -> tuple[str | None, int, bool]:
    """Synthesize speech MP3, store briefly in Redis, and return (audio_url, tts_ms, available)."""
    audio_url, _b64, tts_ms, ok = await synthesize_speech_with_bytes(text, voice=voice)
    return audio_url, tts_ms, ok


def get_cached_tts_audio(audio_id: str) -> bytes | None:
    """Retrieve generated TTS audio bytes by ID from Redis."""
    clean_id = re.sub(r"[^a-zA-Z0-9_-]", "", audio_id)
    if not clean_id:
        return None
    raw = get_redis_client().get(f"tts:{clean_id}")
    if not raw:
        return None
    return base64.b64decode(raw)
