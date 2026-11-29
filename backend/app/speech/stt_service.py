"""Layer 3: Local CPU Vietnamese Speech-to-Text via faster-whisper + ffmpeg."""

from functools import lru_cache
import logging
import os
from pathlib import Path
import subprocess
import tempfile
import time

from faster_whisper import WhisperModel

from app.core.config import get_settings

logger = logging.getLogger(__name__)

DEFAULT_ERP_INITIAL_PROMPT = (
    "SKU-001, SKU-002, SKU-004, SKU-005, SKU-008, WH-HCM, WH-BD, WH-DN, "
    "tồn kho, lệnh sản xuất, nhà cung cấp, in tem, lô hàng, LOT-2611, kiểm kê, bao bì."
)


@lru_cache
def get_whisper_model() -> WhisperModel:
    """Load CPU int8 faster-whisper model once per worker process."""
    settings = get_settings()
    return WhisperModel(
        settings.whisper_model_size,
        device="cpu",
        compute_type=settings.whisper_compute_type,
    )


def _convert_to_wav16k(src_path: str, dst_path: str) -> None:
    """Normalize any Zalo Mini App audio (.aac/.m4a/.mp3/.webm/.wav) to 16kHz mono WAV."""
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        src_path,
        "-ar",
        "16000",
        "-ac",
        "1",
        "-f",
        "wav",
        dst_path,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=20)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg conversion failed: {proc.stderr.strip()}")


def transcribe_audio_bytes(
    audio_bytes: bytes,
    filename: str = "recording.webm",
    initial_prompt: str | None = None,
) -> tuple[str, int]:
    """Transcribe Vietnamese audio bytes on CPU and return (transcript, stt_ms)."""
    if not audio_bytes:
        raise ValueError("Audio payload is empty")

    t0 = time.perf_counter()
    ext = Path(filename).suffix or ".webm"
    src_fd, src_path = tempfile.mkstemp(suffix=ext)
    wav_fd, wav_path = tempfile.mkstemp(suffix=".wav")
    os.close(src_fd)
    os.close(wav_fd)

    try:
        with open(src_path, "wb") as f:
            f.write(audio_bytes)

        _convert_to_wav16k(src_path, wav_path)

        model = get_whisper_model()
        segments, _info = model.transcribe(
            wav_path,
            language="vi",
            initial_prompt=initial_prompt or DEFAULT_ERP_INITIAL_PROMPT,
            vad_filter=True,
            beam_size=3,
        )
        transcript = " ".join(seg.text.strip() for seg in segments if seg.text.strip()).strip()
        stt_ms = int((time.perf_counter() - t0) * 1000)
        return transcript, stt_ms
    finally:
        for tmp in (src_path, wav_path):
            try:
                if os.path.exists(tmp):
                    os.remove(tmp)
            except OSError:
                pass
