"""Natural-language search log (table: search_history)."""

from __future__ import annotations

from supabase import Client

from app.repositories.base import Row
from app.repositories.sqlite import LocalDatabase
from app.repositories.supabase_base import SupabaseTable


class SQLiteSearchHistoryRepository:
    def __init__(self, db: LocalDatabase) -> None:
        self.db = db

    def create(self, row: Row) -> Row:
        return self.db.insert("search_history", row)


class SupabaseSearchHistoryRepository(SupabaseTable):
    def __init__(self, client: Client) -> None:
        super().__init__(client, "search_history")

    def create(self, row: Row) -> Row:
        data = self.rows(self.table().insert(row))
        return data[0] if data else row
