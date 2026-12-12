"""Shelf areas and their stock history (tables: shelves, stock_events)."""

from __future__ import annotations

from supabase import Client

from app.repositories.base import Row
from app.repositories.sqlite import LocalDatabase, encode
from app.repositories.supabase_base import SupabaseTable


class SQLiteInventoryRepository:
    def __init__(self, db: LocalDatabase) -> None:
        self.db = db

    def create(self, row: Row) -> Row:
        return self.db.insert("shelves", row)

    def list(self, user_id: str) -> list[Row]:
        return self.db.fetch_all("SELECT * FROM shelves WHERE user_id = ? ORDER BY created_at", (user_id,))

    def update(self, user_id: str, shelf_id: str, values: Row) -> None:
        columns = ", ".join(f"{c} = ?" for c in values)
        self.db.execute(
            f"UPDATE shelves SET {columns} WHERE user_id = ? AND id = ?",
            (*(encode(c, v) for c, v in values.items()), user_id, shelf_id),
        )

    def delete(self, user_id: str, shelf_id: str) -> None:
        self.db.execute("DELETE FROM shelves WHERE user_id = ? AND id = ?", (user_id, shelf_id))

    def add_event(self, row: Row) -> None:
        self.db.insert("stock_events", row)

    def events(self, user_id: str, since: str | None, limit: int) -> list[Row]:
        return self.db.fetch_all(
            "SELECT * FROM stock_events WHERE user_id = ? AND at > ? ORDER BY at DESC LIMIT ?",
            (user_id, since or "", limit),
        )


class SupabaseInventoryRepository(SupabaseTable):
    def __init__(self, client: Client) -> None:
        super().__init__(client, "shelves")

    def create(self, row: Row) -> Row:
        data = self.rows(self.table().insert(row))
        return data[0] if data else row

    def list(self, user_id: str) -> list[Row]:
        return self.rows(self.table().select("*").eq("user_id", user_id).order("created_at"))

    def update(self, user_id: str, shelf_id: str, values: Row) -> None:
        self.run(self.table().update(values).eq("user_id", user_id).eq("id", shelf_id))

    def delete(self, user_id: str, shelf_id: str) -> None:
        self.run(self.table().delete().eq("user_id", user_id).eq("id", shelf_id))

    def add_event(self, row: Row) -> None:
        self.run(self.client.table("stock_events").insert(row))

    def events(self, user_id: str, since: str | None, limit: int) -> list[Row]:
        query = self.client.table("stock_events").select("*").eq("user_id", user_id)
        if since:
            query = query.gt("at", since)
        return self.rows(query.order("at", desc=True).limit(limit))
