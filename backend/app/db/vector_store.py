"""Layer 2: Qdrant Vector Store & CPU-only fastembed SOP Ingestion Pipeline."""

from functools import lru_cache
from pathlib import Path
import re
import uuid
from typing import Any

from fastembed import TextEmbedding
from pypdf import PdfReader
from qdrant_client import QdrantClient
from qdrant_client.models import Distance, FieldCondition, Filter, MatchValue, PointStruct, VectorParams

from app.core.config import get_settings

EMBEDDING_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
EMBEDDING_DIM = 384
DEFAULT_SOP_DIR = Path(__file__).resolve().parents[2] / "data" / "sop"


@lru_cache
def get_embedding_model() -> TextEmbedding:
    """Load CPU-only fastembed multilingual-e5-small model once."""
    return TextEmbedding(model_name=EMBEDDING_MODEL)


def get_qdrant_client() -> QdrantClient:
    settings = get_settings()
    return QdrantClient(url=settings.qdrant_url, timeout=10.0)


def ensure_sop_collection(client: QdrantClient | None = None) -> str:
    """Create Qdrant SOP collection if it does not exist."""
    settings = get_settings()
    qdrant = client or get_qdrant_client()
    collection = settings.qdrant_collection_sop
    existing = {c.name for c in qdrant.get_collections().collections}
    if collection not in existing:
        qdrant.create_collection(
            collection_name=collection,
            vectors_config=VectorParams(size=EMBEDDING_DIM, distance=Distance.COSINE),
        )
    return collection


def _parse_sop_markdown(file_path: Path) -> tuple[dict[str, str], list[dict[str, str]]]:
    raw = file_path.read_text(encoding="utf-8")
    meta = {"department": "GENERAL", "doc_name": file_path.stem}
    lines = raw.splitlines()
    body_start = 0

    for idx, line in enumerate(lines[:10]):
        if ":" in line and not line.startswith("#"):
            k, v = line.split(":", 1)
            k_clean = k.strip().lower()
            if k_clean in {"department", "doc_name"}:
                meta[k_clean] = v.strip()
                body_start = idx + 1
        elif line.strip() == "":
            if body_start > 0:
                body_start = idx + 1
                break

    body = "\n".join(lines[body_start:]).strip()
    sections = re.split(r"(?=^##\s+)", body, flags=re.MULTILINE)
    chunks: list[dict[str, str]] = []
    for sec in sections:
        sec_clean = sec.strip()
        if not sec_clean:
            continue
        first_line = sec_clean.splitlines()[0].lstrip("#").strip()
        chunks.append({
            "doc_name": meta["doc_name"],
            "department": meta["department"].upper(),
            "section": first_line,
            "content": sec_clean,
        })
    return meta, chunks


def _parse_sop_pdf(file_path: Path) -> list[dict[str, str]]:
    reader = PdfReader(str(file_path))
    chunks: list[dict[str, str]] = []
    for idx, page in enumerate(reader.pages, start=1):
        text = (page.extract_text() or "").strip()
        if text:
            chunks.append({
                "doc_name": file_path.stem,
                "department": "GENERAL",
                "section": f"Page {idx}",
                "content": text,
            })
    return chunks


def ingest_sop_directory(sop_dir: Path | None = None) -> int:
    """Embed all .md and .pdf SOP documents into Qdrant using CPU fastembed."""
    target_dir = sop_dir or DEFAULT_SOP_DIR
    if not target_dir.exists():
        return 0

    all_chunks: list[dict[str, str]] = []
    for file_path in sorted(target_dir.iterdir()):
        if file_path.suffix.lower() == ".md":
            _, md_chunks = _parse_sop_markdown(file_path)
            all_chunks.extend(md_chunks)
        elif file_path.suffix.lower() == ".pdf":
            all_chunks.extend(_parse_sop_pdf(file_path))

    if not all_chunks:
        return 0

    model = get_embedding_model()
    passages = [f"{c['doc_name']} - {c['section']}\n{c['content']}" for c in all_chunks]
    vectors = [vec.tolist() for vec in model.embed(passages)]

    qdrant = get_qdrant_client()
    collection = ensure_sop_collection(qdrant)

    points = [
        PointStruct(
            id=str(uuid.uuid5(uuid.NAMESPACE_DNS, f"{c['doc_name']}::{c['section']}")),
            vector=vec,
            payload=c,
        )
        for c, vec in zip(all_chunks, vectors, strict=True)
    ]
    qdrant.upsert(collection_name=collection, points=points)
    return len(points)


def search_sop(
    query: str,
    department: str | None = None,
    limit: int = 4,
) -> list[dict[str, Any]]:
    """Search Qdrant SOP collection using CPU fastembed multilingual model."""
    qdrant = get_qdrant_client()
    collection = ensure_sop_collection(qdrant)
    model = get_embedding_model()
    query_vector = next(model.embed([query])).tolist()

    query_filter = None
    if department and department.upper() not in {"ALL", "MANAGEMENT", "ADMIN"}:
        query_filter = Filter(
            should=[
                FieldCondition(key="department", match=MatchValue(value=department.upper())),
                FieldCondition(key="department", match=MatchValue(value="GENERAL")),
            ]
        )

    results = qdrant.query_points(
        collection_name=collection,
        query=query_vector,
        query_filter=query_filter,
        limit=limit,
    )
    hits: list[dict[str, Any]] = []
    for pt in results.points:
        payload = dict(pt.payload or {})
        hits.append({
            "score": round(float(pt.score), 4),
            "doc_name": payload.get("doc_name", ""),
            "section": payload.get("section", ""),
            "department": payload.get("department", ""),
            "content": payload.get("content", ""),
        })
    return hits


if __name__ == "__main__":
    count = ingest_sop_directory()
    print(f"Ingested {count} SOP chunks into Qdrant.")
