"""Small helpers shared by the Supabase repository implementations."""

from __future__ import annotations

import logging
from typing import Any

from supabase import Client

from app.core.errors import DatabaseError
from app.repositories.base import Row

logger = logging.getLogger(__name__)


class SupabaseTable:
    def __init__(self, client: Client, table: str) -> None:
        self.client = client
        self.table_name = table

    def table(self) -> Any:
        return self.client.table(self.table_name)

    def run(self, query: Any) -> Any:
        """Execute a PostgREST query, normalising failures into DatabaseError."""
        try:
            return query.execute()
        except Exception as exc:
            logger.exception("Supabase query on %s failed", self.table_name)
            raise DatabaseError(f"Supabase query on '{self.table_name}' failed: {exc}") from exc

    def rows(self, query: Any) -> list[Row]:
        return list(self.run(query).data or [])

    def first(self, query: Any) -> Row | None:
        data = self.rows(query.limit(1))
        return data[0] if data else None


def escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", r"\%").replace("_", r"\_")
