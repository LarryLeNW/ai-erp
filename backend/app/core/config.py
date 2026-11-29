"""Application configuration loaded from environment variables."""

from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Centralized settings for all 7 layers of the ERP Zalo Assistant."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # OpenRouter LLM (Layer 3)
    openrouter_api_key: str = ""
    openrouter_base_url: str = "https://openrouter.ai/api/v1"
    openrouter_primary_model: str = "google/gemini-2.5-flash-lite"
    openrouter_fallback_models: str = "openai/gpt-4o-mini,google/gemini-2.5-flash,deepseek/deepseek-chat"
    openrouter_site_url: str = "https://erp-assistant.local"
    openrouter_app_name: str = "ERP-Zalo-Assistant"

    # PostgreSQL (Layer 2 & Layer 5)
    database_readonly_url: str = "postgresql://erp_readonly:erp_readonly_pass@localhost:5432/erp_assistant"
    database_rw_url: str = "postgresql://app_rw:app_rw_pass@localhost:5432/erp_assistant"

    # Redis & Qdrant (Layer 1 & Layer 2)
    redis_url: str = "redis://localhost:6379/0"
    qdrant_url: str = "http://localhost:6333"
    qdrant_collection_sop: str = "erp_sop_docs"

    # Security & Auth (Layer 5)
    jwt_secret: str = "dev-change-this-secret-key-in-production-min-32-chars"
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 720
    auth_verify_zalo_token: bool = False
    zalo_app_secret: str = ""
    cors_origins: str = "*"

    # Speech & Print Server (Layer 2 & 3)
    whisper_model_size: str = "Systran/faster-whisper-base"
    whisper_compute_type: str = "int8"
    tts_engine: str = "piper"
    tts_voice: str = "vi-VN-HoaiMyNeural"
    piper_model_path: str = "/root/.cache/piper/vi_VN-vais1000-medium.onnx"
    print_server_mode: str = "MOCK"
    print_server_host: str = "192.168.1.200"
    print_server_port: int = 9100

    @property
    def fallback_models_list(self) -> list[str]:
        return [m.strip() for m in self.openrouter_fallback_models.split(",") if m.strip()]

    @property
    def cors_origins_list(self) -> list[str]:
        raw = self.cors_origins.strip()
        if not raw or raw == "*":
            return ["*"]
        return [o.strip() for o in raw.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
