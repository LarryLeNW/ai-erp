"""Layer 3: OpenRouter Free-Tier LLM Client with Auto-Fallback & RBAC-Aware Semantic Cache."""

import json
import logging
import math
import re
import time
from typing import Any, TypeVar

from langchain_core.messages import BaseMessage
from langchain_openai import ChatOpenAI
from pydantic import BaseModel

from app.core.config import get_settings
from app.db.redis_client import get_redis_client
from app.db.vector_store import get_embedding_model

logger = logging.getLogger(__name__)
TModel = TypeVar("TModel", bound=BaseModel)


class OpenRouterResult(BaseModel):
    content: str
    model_used: str
    is_fallback: bool = False
    cache_hit: bool = False
    latency_ms: int = 0


def _cosine_similarity(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    norm_a = math.sqrt(sum(x * x for x in a))
    norm_b = math.sqrt(sum(y * y for y in b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def extract_json_payload(raw_text: str) -> str:
    """Extract JSON object from raw LLM response or markdown code fences."""
    cleaned = raw_text.strip()
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", cleaned, flags=re.DOTALL)
    if fenced:
        return fenced.group(1).strip()
    brace_start = cleaned.find("{")
    brace_end = cleaned.rfind("}")
    if brace_start != -1 and brace_end > brace_start:
        return cleaned[brace_start : brace_end + 1]
    return cleaned


class SemanticCache:
    """Redis-backed semantic cache strictly partitioned by user role & allowed warehouses."""

    def __init__(self, threshold: float = 0.94, ttl_seconds: int = 300, max_entries: int = 50) -> None:
        self.threshold = threshold
        self.ttl_seconds = ttl_seconds
        self.max_entries = max_entries

    @staticmethod
    def _namespace_key(role: str, allowed_warehouses: list[str]) -> str:
        wh_part = ",".join(sorted(w.strip() for w in allowed_warehouses if w.strip()))
        return f"semcache:{role.upper()}:{wh_part}"

    def lookup(self, query_text: str, role: str, allowed_warehouses: list[str]) -> str | None:
        if not query_text.strip():
            return None
        try:
            redis_cli = get_redis_client()
            key = self._namespace_key(role, allowed_warehouses)
            raw_items = redis_cli.lrange(key, 0, self.max_entries - 1)
            if not raw_items:
                return None

            query_vec = next(get_embedding_model().embed([query_text])).tolist()
            best_score = 0.0
            best_response: str | None = None
            for raw in raw_items:
                entry = json.loads(raw)
                score = _cosine_similarity(query_vec, entry["embedding"])
                if score >= self.threshold and score > best_score:
                    best_score = score
                    best_response = entry["response"]
            return best_response
        except Exception as exc:
            logger.warning("SemanticCache lookup skipped: %s", exc)
            return None

    def store(self, query_text: str, response_text: str, role: str, allowed_warehouses: list[str]) -> None:
        if not query_text.strip() or not response_text.strip():
            return
        try:
            redis_cli = get_redis_client()
            key = self._namespace_key(role, allowed_warehouses)
            query_vec = next(get_embedding_model().embed([query_text])).tolist()
            payload = json.dumps(
                {"query": query_text, "embedding": query_vec, "response": response_text},
                ensure_ascii=False,
            )
            redis_cli.lpush(key, payload)
            redis_cli.ltrim(key, 0, self.max_entries - 1)
            redis_cli.expire(key, self.ttl_seconds)
        except Exception as exc:
            logger.warning("SemanticCache store skipped: %s", exc)


class OpenRouterClient:
    """Wrapper around LangChain ChatOpenAI targeting OpenRouter :free models with Auto-Fallback."""

    def __init__(self) -> None:
        self.settings = get_settings()
        self.cache = SemanticCache()

    def get_model_chain(self) -> list[str]:
        chain = [self.settings.openrouter_primary_model]
        for fb in self.settings.fallback_models_list:
            if fb not in chain:
                chain.append(fb)
        return chain

    def _build_chat_model(self, model_name: str, temperature: float = 0.1) -> ChatOpenAI:
        return ChatOpenAI(
            model=model_name,
            api_key=self.settings.openrouter_api_key or "missing-key",
            base_url=self.settings.openrouter_base_url,
            temperature=temperature,
            timeout=25.0,
            max_retries=0,
            default_headers={
                "HTTP-Referer": self.settings.openrouter_site_url,
                "X-Title": self.settings.openrouter_app_name,
            },
        )

    def invoke(
        self,
        messages: list[BaseMessage] | list[dict[str, str]],
        *,
        temperature: float = 0.1,
        schema_cls: type[TModel] | None = None,
        cache_query: str | None = None,
        cache_role: str = "",
        cache_warehouses: list[str] | None = None,
        allow_cache: bool = False,
    ) -> OpenRouterResult:
        """Invoke primary OpenRouter model and automatically fall back on 429/503/errors."""
        t0 = time.perf_counter()

        if allow_cache and cache_query:
            cached = self.cache.lookup(cache_query, cache_role, cache_warehouses or [])
            if cached is not None:
                if schema_cls is not None:
                    try:
                        schema_cls.model_validate_json(extract_json_payload(cached))
                    except Exception:
                        cached = None
                if cached is not None:
                    return OpenRouterResult(
                        content=cached,
                        model_used="redis-semantic-cache",
                        is_fallback=False,
                        cache_hit=True,
                        latency_ms=int((time.perf_counter() - t0) * 1000),
                    )

        models = self.get_model_chain()
        last_error: Exception | None = None

        for idx, model_name in enumerate(models):
            try:
                llm = self._build_chat_model(model_name, temperature=temperature)
                resp = llm.invoke(messages)
                content = resp.content if isinstance(resp.content, str) else json.dumps(resp.content, ensure_ascii=False)
                if not content or not content.strip():
                    raise ValueError(f"Empty response from {model_name}")

                if schema_cls is not None:
                    json_str = extract_json_payload(content)
                    schema_cls.model_validate_json(json_str)
                    content = json_str

                if allow_cache and cache_query:
                    self.cache.store(cache_query, content, cache_role, cache_warehouses or [])

                return OpenRouterResult(
                    content=content,
                    model_used=model_name,
                    is_fallback=(idx > 0),
                    cache_hit=False,
                    latency_ms=int((time.perf_counter() - t0) * 1000),
                )
            except Exception as exc:
                logger.warning("OpenRouter model '%s' failed (idx=%d): %s", model_name, idx, exc)
                last_error = exc

        raise RuntimeError(f"All OpenRouter models failed ({models}): {last_error}")

    def invoke_json(
        self,
        messages: list[BaseMessage] | list[dict[str, str]],
        schema_cls: type[TModel],
        *,
        temperature: float = 0.1,
        cache_query: str | None = None,
        cache_role: str = "",
        cache_warehouses: list[str] | None = None,
        allow_cache: bool = False,
    ) -> tuple[TModel, OpenRouterResult]:
        """Invoke OpenRouter and return validated Pydantic model + metadata."""
        res = self.invoke(
            messages,
            temperature=temperature,
            schema_cls=schema_cls,
            cache_query=cache_query,
            cache_role=cache_role,
            cache_warehouses=cache_warehouses,
            allow_cache=allow_cache,
        )
        parsed = schema_cls.model_validate_json(extract_json_payload(res.content))
        return parsed, res
