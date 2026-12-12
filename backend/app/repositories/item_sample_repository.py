"""Reference photos of the user's own items (table: item_samples).

Each row is one example of an item ("wallet", "airpods") with its image
embedding. The item recognizer compares new detections against these.
"""

from __future__ import annotations

from supabase import Client

from app.repositories.base import Row
from app.repositories.sqlite import LocalDatabase
from app.repositories.supabase_base import SupabaseTable


class SQLiteItemSampleRepository:
    def __init__(self, db: LocalDatabase) -> None:
        self.db = db

    def create(self, row: Row) -> Row:
        return self.db.insert("item_samples", row)

    def list(self, user_id: str) -> list[Row]:
        return self.db.fetch_all(
            "SELECT * FROM item_samples WHERE user_id = ? ORDER BY lower(name), created_at", (user_id,)
        )

    def distinct_names(self) -> list[str]:
        return [r["name"] for r in self.db.fetch_all("SELECT DISTINCT name FROM item_samples")]

    def get(self, user_id: str, sample_id: str) -> Row | None:
        return self.db.fetch_one(
            "SELECT * FROM item_samples WHERE user_id = ? AND id = ?", (user_id, sample_id)
        )

    def delete(self, user_id: str, sample_id: str) -> bool:
        return self.db.execute("DELETE FROM item_samples WHERE user_id = ? AND id = ?", (user_id, sample_id)) > 0

    def delete_item(self, user_id: str, name: str) -> list[Row]:
        rows = self.db.fetch_all(
            "SELECT * FROM item_samples WHERE user_id = ? AND lower(name) = lower(?)", (user_id, name)
        )
        self.db.execute("DELETE FROM item_samples WHERE user_id = ? AND lower(name) = lower(?)", (user_id, name))
        return rows


class SupabaseItemSampleRepository(SupabaseTable):
    def __init__(self, client: Client) -> None:
        super().__init__(client, "item_samples")

    def create(self, row: Row) -> Row:
        data = self.rows(self.table().insert(row))
        return data[0] if data else row

    def list(self, user_id: str) -> list[Row]:
        return self.rows(self.table().select("*").eq("user_id", user_id).order("name").order("created_at"))

    def distinct_names(self) -> list[str]:
        return sorted({r["name"] for r in self.rows(self.table().select("name"))})

    def get(self, user_id: str, sample_id: str) -> Row | None:
        return self.first(self.table().select("*").eq("user_id", user_id).eq("id", sample_id))

    def delete(self, user_id: str, sample_id: str) -> bool:
        return len(self.rows(self.table().delete().eq("user_id", user_id).eq("id", sample_id))) > 0

    def delete_item(self, user_id: str, name: str) -> list[Row]:
        return self.rows(self.table().delete().eq("user_id", user_id).ilike("name", name))
