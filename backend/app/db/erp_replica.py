"""Database helpers separating strictly read-only ERP queries from app_rw operations."""

from contextlib import contextmanager
from typing import Any, Iterator

import psycopg
from psycopg.rows import dict_row

from app.core.config import get_settings


def execute_readonly_query(
    sql: str,
    allowed_warehouses: list[str],
    user_role: str,
    max_rows: int = 20,
) -> list[dict[str, Any]]:
    """Run a pre-validated SELECT query as erp_readonly with RLS and statement timeout."""
    settings = get_settings()
    wh_csv = ",".join(w.strip() for w in allowed_warehouses if w.strip())

    with psycopg.connect(settings.database_readonly_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("SET LOCAL TRANSACTION READ ONLY")
            cur.execute("SET LOCAL statement_timeout = '5000ms'")
            cur.execute("SELECT set_config('app.allowed_warehouses', %s, true)", (wh_csv,))
            cur.execute("SELECT set_config('app.user_role', %s, true)", (user_role,))
            cur.execute(sql)
            rows = cur.fetchmany(max_rows)
            return [dict(r) for r in rows]


@contextmanager
def get_rw_connection() -> Iterator[psycopg.Connection]:
    """Open a read-write connection as app_rw for auth, HITL print_jobs, and llm_traces."""
    settings = get_settings()
    with psycopg.connect(settings.database_rw_url, row_factory=dict_row) as conn:
        yield conn


def check_postgres_health() -> dict[str, str]:
    """Verify both erp_readonly and app_rw connections respond."""
    settings = get_settings()
    with psycopg.connect(settings.database_readonly_url) as conn_ro:
        with conn_ro.cursor() as cur:
            cur.execute("SELECT 1")
            cur.fetchone()
    with psycopg.connect(settings.database_rw_url) as conn_rw:
        with conn_rw.cursor() as cur:
            cur.execute("SELECT 1")
            cur.fetchone()
    return {"postgres_ro": "ok", "postgres_rw": "ok"}
