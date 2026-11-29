"""Redis client singleton for session memory, semantic cache, HITL drafts, and alert dedup."""

from functools import lru_cache
import redis

from app.core.config import get_settings


@lru_cache
def get_redis_client() -> redis.Redis:
    settings = get_settings()
    return redis.Redis.from_url(settings.redis_url, decode_responses=True)


def check_redis_health() -> str:
    client = get_redis_client()
    return "ok" if client.ping() else "error"
