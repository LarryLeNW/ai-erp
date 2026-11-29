"""Layer 5 Guardrails: SQL Read-Only AST Validator, RBAC Column Guard, and 2-Way PII Masking."""

import re
from typing import Any

import sqlglot
from sqlglot import exp

ALLOWED_ERP_TABLES = frozenset({
    "warehouses",
    "products",
    "inventory",
    "production_orders",
    "suppliers",
})

SENSITIVE_COLUMNS_NON_ADMIN = frozenset({
    "cost_price",
    "unit_cost",
    "payroll",
    "password_hash",
})

BLOCKED_SQL_FUNCTIONS = frozenset({
    "pg_sleep",
    "pg_read_file",
    "pg_read_binary_file",
    "pg_ls_dir",
    "pg_stat_file",
    "dblink",
    "dblink_exec",
    "lo_import",
    "lo_export",
    "lo_get",
    "lo_put",
    "query_to_xml",
    "pg_terminate_backend",
    "pg_cancel_backend",
    "inet_client_addr",
})

_FORBIDDEN_AST_NAMES = (
    "Insert",
    "Update",
    "Delete",
    "Drop",
    "Alter",
    "Create",
    "Command",
    "TruncateTable",
    "Into",
    "Lock",
    "Copy",
    "Merge",
    "Pragma",
    "Set",
    "Use",
    "Grant",
    "Revoke",
)
FORBIDDEN_AST_TYPES = tuple(
    cls for name in _FORBIDDEN_AST_NAMES if (cls := getattr(exp, name, None)) is not None
)

MAX_SQL_ROWS = 20


class SQLGuardrailError(ValueError):
    """Raised when generated SQL violates read-only, AST, or RBAC rules."""


def validate_and_clamp_sql(sql: str, user_role: str, max_rows: int = MAX_SQL_ROWS) -> str:
    """Validate SQL AST via sqlglot, enforce RBAC & table allowlist, and clamp LIMIT."""
    if not sql or not sql.strip():
        raise SQLGuardrailError("Empty SQL query")

    try:
        statements = sqlglot.parse(sql, read="postgres")
    except Exception as exc:
        raise SQLGuardrailError(f"SQL syntax parse error: {exc}") from exc

    statements = [s for s in statements if s is not None]
    if len(statements) != 1:
        raise SQLGuardrailError("Exactly one SQL statement is allowed")

    stmt = statements[0]
    if not isinstance(stmt, exp.Select):
        raise SQLGuardrailError(f"Only SELECT statements are allowed, got {type(stmt).__name__}")

    role_upper = (user_role or "").upper()
    referenced_tables: set[str] = set()
    cte_names: set[str] = set()

    for cte in stmt.find_all(exp.CTE):
        alias = cte.alias_or_name
        if alias:
            cte_names.add(alias.lower())

    for node in stmt.walk():
        if FORBIDDEN_AST_TYPES and isinstance(node, FORBIDDEN_AST_TYPES):
            raise SQLGuardrailError(f"Forbidden SQL construct: {type(node).__name__}")

        if isinstance(node, exp.Select):
            if node.args.get("into") is not None:
                raise SQLGuardrailError("SELECT INTO is forbidden")
            if node.args.get("locks"):
                raise SQLGuardrailError("Row locking clauses (FOR UPDATE/SHARE) are forbidden")

        if isinstance(node, exp.Table):
            schema_name = (node.db or "").lower()
            table_name = (node.name or "").lower()
            if schema_name in {"pg_catalog", "information_schema"} or table_name.startswith("pg_"):
                raise SQLGuardrailError(f"System table access is forbidden: {table_name}")
            if table_name and table_name not in cte_names:
                if table_name not in ALLOWED_ERP_TABLES:
                    raise SQLGuardrailError(f"Table '{table_name}' is not in ERP read-only allowlist")
                referenced_tables.add(table_name)

        if isinstance(node, (exp.Func, exp.Anonymous)):
            func_name = (
                node.name if isinstance(node, exp.Anonymous) else node.sql_name()
            ).lower()
            if func_name in BLOCKED_SQL_FUNCTIONS:
                raise SQLGuardrailError(f"Forbidden SQL function: {func_name}")

        if isinstance(node, exp.Column):
            col_name = (node.name or "").lower()
            if col_name == "password_hash":
                raise SQLGuardrailError("Access to credential columns is forbidden")
            if role_upper != "ADMIN" and col_name in SENSITIVE_COLUMNS_NON_ADMIN:
                raise SQLGuardrailError(
                    f"RBAC violation: role '{role_upper}' cannot query column '{col_name}'"
                )

    # Prevent non-ADMIN from bypassing column restriction via SELECT * on products
    if role_upper != "ADMIN" and "products" in referenced_tables:
        for star in stmt.find_all(exp.Star):
            # Allow COUNT(*) inside Aggregations, block projection SELECT * or p.*
            if not isinstance(star.parent, exp.Count):
                raise SQLGuardrailError(
                    "RBAC violation: non-ADMIN cannot use SELECT * when querying products; specify explicit allowed columns"
                )

    # Clamp outer LIMIT <= max_rows
    existing_limit = stmt.args.get("limit")
    should_set_limit = True
    if existing_limit and isinstance(existing_limit.expression, exp.Literal) and existing_limit.expression.is_int:
        if int(existing_limit.expression.this) <= max_rows:
            should_set_limit = False

    if should_set_limit:
        stmt.limit(max_rows, copy=False)

    return stmt.sql(dialect="postgres")


# === 2-Way PII Masking ===

_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PHONE_RE = re.compile(
    r"(?<![A-Z0-9-])(?:\+84|84|0)(?:3|5|7|8|9)[0-9]{1}[\s.-]?[0-9]{3,4}[\s.-]?[0-9]{3,4}(?![A-Z0-9-])"
)
_CCCD_RE = re.compile(r"(?<![A-Za-z0-9-])(?:\d{12}|\d{9})(?![A-Za-z0-9-])")

PII_ROW_COLUMNS = frozenset({"phone", "email", "address", "contact_name", "cccd", "id_number"})
COST_ROW_COLUMNS = frozenset({"cost_price", "unit_cost"})


class PIIMasker:
    """Request-scoped 2-way PII masker before sending prompts or DB rows to OpenRouter."""

    def __init__(self) -> None:
        self._to_placeholder: dict[str, str] = {}
        self._to_original: dict[str, str] = {}
        self._counters: dict[str, int] = {"EMAIL": 0, "PHONE": 0, "ID": 0, "ADDR": 0, "COST": 0}

    def _register(self, category: str, value: str) -> str:
        if value in self._to_placeholder:
            return self._to_placeholder[value]
        self._counters[category] = self._counters.get(category, 0) + 1
        placeholder = f"[{category}_{self._counters[category]}]"
        self._to_placeholder[value] = placeholder
        self._to_original[placeholder] = value
        return placeholder

    def mask_text(self, text: str) -> str:
        """Mask emails, Vietnamese phone numbers, and 9/12-digit IDs in free text."""
        if not text:
            return text
        masked = _EMAIL_RE.sub(lambda m: self._register("EMAIL", m.group(0)), text)
        masked = _PHONE_RE.sub(lambda m: self._register("PHONE", m.group(0)), masked)
        masked = _CCCD_RE.sub(lambda m: self._register("ID", m.group(0)), masked)
        return masked

    def mask_rows(
        self,
        rows: list[dict[str, Any]],
        mask_cost_fields: bool = True,
    ) -> list[dict[str, Any]]:
        """Mask PII columns (and optionally cost columns) inside SQL result rows before LLM call."""
        masked_rows: list[dict[str, Any]] = []
        for row in rows:
            new_row: dict[str, Any] = {}
            for key, val in row.items():
                key_l = key.lower()
                if val is None:
                    new_row[key] = None
                elif key_l == "email":
                    new_row[key] = self._register("EMAIL", str(val))
                elif key_l == "phone":
                    new_row[key] = self._register("PHONE", str(val))
                elif key_l in {"cccd", "id_number"}:
                    new_row[key] = self._register("ID", str(val))
                elif key_l == "address":
                    new_row[key] = self._register("ADDR", str(val))
                elif mask_cost_fields and key_l in COST_ROW_COLUMNS:
                    new_row[key] = self._register("COST", str(val))
                elif isinstance(val, str):
                    new_row[key] = self.mask_text(val)
                else:
                    new_row[key] = val
            masked_rows.append(new_row)
        return masked_rows

    def unmask_text(self, text: str) -> str:
        """Restore masked placeholders back to original values when authorized."""
        if not text or not self._to_original:
            return text
        restored = text
        for placeholder, original in self._to_original.items():
            restored = restored.replace(placeholder, original)
        return restored

    def unmask_data(self, obj: Any) -> Any:
        """Recursively restore placeholders in dict/list payloads."""
        if isinstance(obj, str):
            return self.unmask_text(obj)
        if isinstance(obj, list):
            return [self.unmask_data(item) for item in obj]
        if isinstance(obj, dict):
            return {k: self.unmask_data(v) for k, v in obj.items()}
        return obj
