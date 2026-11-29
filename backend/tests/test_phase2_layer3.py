"""Phase 2 Gate Tests: OpenRouter Fallback & Semantic Cache, TTS, STT, and AssistantResponse."""

import asyncio
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from app.db.redis_client import get_redis_client
from app.llm.openrouter_client import OpenRouterClient
from app.main import app
from app.schemas.response import AssistantResponse
from app.speech.stt_service import transcribe_audio_bytes
from app.speech.tts_service import strip_markdown_for_tts, synthesize_speech


def test_openrouter_auto_fallback_and_json_schema() -> None:
    client = OpenRouterClient()
    call_order: list[str] = []

    def fake_build(model_name: str, temperature: float = 0.1) -> MagicMock:
        call_order.append(model_name)
        mock_llm = MagicMock()
        if model_name == client.get_model_chain()[0]:
            mock_llm.invoke.side_effect = RuntimeError("429 Too Many Requests: Rate limit exceeded")
        else:
            mock_resp = MagicMock()
            mock_resp.content = """```json
{
  "voice_summary": "Tồn kho SKU-001 tại kho HCM còn 1200 cái.",
  "text_detail": "| SKU | Kho | SL |\\n|---|---|---|\\n| SKU-001 | WH-HCM | 1200 |",
  "ui_card_type": "INVENTORY_TABLE",
  "ui_card_data": {"rows": [{"sku": "SKU-001", "warehouse": "WH-HCM", "quantity": 1200}]},
  "hitl_action_id": null
}
```"""
            mock_llm.invoke.return_value = mock_resp
        return mock_llm

    with patch.object(client, "_build_chat_model", side_effect=fake_build):
        parsed, meta = client.invoke_json(
            [{"role": "user", "content": "Tồn kho SKU-001"}],
            AssistantResponse,
        )

    assert len(call_order) == 2
    assert meta.is_fallback is True
    assert meta.model_used == client.get_model_chain()[1]
    assert parsed.ui_card_type == "INVENTORY_TABLE"
    assert "1200" in parsed.voice_summary


def test_semantic_cache_isolated_by_rbac_role() -> None:
    redis_cli = get_redis_client()
    redis_cli.delete("semcache:WAREHOUSE:WH-HCM", "semcache:OPERATOR:WH-BD")

    client = OpenRouterClient()
    invoke_counter = 0

    def fake_build(model_name: str, temperature: float = 0.1) -> MagicMock:
        nonlocal invoke_counter
        invoke_counter += 1
        mock_llm = MagicMock()
        mock_resp = MagicMock()
        mock_resp.content = (
            '{"voice_summary": "Kho HCM có 1200 cái.", "text_detail": "Chi tiết", '
            '"ui_card_type": "INVENTORY_TABLE", "ui_card_data": {}, "hitl_action_id": null}'
        )
        mock_llm.invoke.return_value = mock_resp
        return mock_llm

    unique_q = "Kiểm tra tồn kho hộp carton SKU-001 phase2 test"
    with patch.object(client, "_build_chat_model", side_effect=fake_build):
        _, meta1 = client.invoke_json(
            [{"role": "user", "content": unique_q}],
            AssistantResponse,
            cache_query=unique_q,
            cache_role="WAREHOUSE",
            cache_warehouses=["WH-HCM"],
            allow_cache=True,
        )
        _, meta2 = client.invoke_json(
            [{"role": "user", "content": unique_q}],
            AssistantResponse,
            cache_query=unique_q,
            cache_role="WAREHOUSE",
            cache_warehouses=["WH-HCM"],
            allow_cache=True,
        )
        # Different role/warehouse must NOT reuse cached response
        _, meta3 = client.invoke_json(
            [{"role": "user", "content": unique_q}],
            AssistantResponse,
            cache_query=unique_q,
            cache_role="OPERATOR",
            cache_warehouses=["WH-BD"],
            allow_cache=True,
        )

    assert meta1.cache_hit is False
    assert meta2.cache_hit is True
    assert meta3.cache_hit is False
    assert invoke_counter == 2


def test_tts_strip_markdown_and_offline_fallback() -> None:
    cleaned = strip_markdown_for_tts("**Tồn kho** `SKU-001` xem [tại đây](https://local) | 1200 cái")
    assert "*" not in cleaned
    assert "`" not in cleaned
    assert "https://" not in cleaned

    # Offline fallback via espeak-ng still produces playable MP3
    with patch("app.speech.tts_service._edge_tts_to_bytes", side_effect=RuntimeError("offline")):
        url, _ms, available = asyncio.run(synthesize_speech("Xin chào"))
    assert available is True
    assert url is not None and url.endswith(".mp3")

    # Even if all TTS engines fail, synthesize_speech degrades gracefully without raising
    with (
        patch("app.speech.tts_service._edge_tts_to_bytes", side_effect=RuntimeError("offline")),
        patch("app.speech.tts_service._piper_or_espeak_fallback", return_value=None),
    ):
        url2, _ms2, available2 = asyncio.run(synthesize_speech("Xin chào"))
    assert url2 is None
    assert available2 is False


def test_real_tts_to_stt_roundtrip() -> None:
    """Synthesize Vietnamese speech with edge-tts, serve MP3, and transcribe via faster-whisper CPU."""
    sample_text = "Kiểm tra tồn kho mã sản phẩm SKU 001 tại kho Bình Dương."
    audio_url, tts_ms, available = asyncio.run(synthesize_speech(sample_text))
    assert available is True
    assert audio_url is not None and audio_url.endswith(".mp3")
    assert tts_ms >= 0

    client = TestClient(app)
    mp3_resp = client.get(audio_url)
    assert mp3_resp.status_code == 200
    assert mp3_resp.headers["content-type"].startswith("audio/mpeg")
    assert len(mp3_resp.content) > 500

    transcript, stt_ms = transcribe_audio_bytes(mp3_resp.content, filename="tts_roundtrip.mp3")
    assert stt_ms >= 0
    assert len(transcript) > 5
    lower_t = transcript.lower()
    assert "tồn kho" in lower_t or "bình dương" in lower_t or "sku" in lower_t
