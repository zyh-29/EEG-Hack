"""Items the user wants alerts for (table: alert_rules)."""

from __future__ import annotations

import uuid

from supabase import Client

from app.repositories.base import utc_now_iso
from app.repositories.sqlite import LocalDatabase
from app.repositories.supabase_base import SupabaseTable


class SQLiteAlertRuleRepository:
    def __init__(self, db: LocalDatabase) -> None:
        self.db = db

    def names(self, user_id: str) -> list[str]:
        rows = self.db.fetch_all("SELECT name FROM alert_rules WHERE user_id = ? ORDER BY name", (user_id,))
        return [r["name"] for r in rows]

    def add(self, user_id: str, name: str) -> None:
        self.db.execute(
            "INSERT OR IGNORE INTO alert_rules (id, user_id, name, created_at) VALUES (?, ?, ?, ?)",
            (str(uuid.uuid4()), user_id, name, utc_now_iso()),
        )

    def remove(self, user_id: str, name: str) -> None:
        self.db.execute("DELETE FROM alert_rules WHERE user_id = ? AND lower(name) = lower(?)", (user_id, name))


class SupabaseAlertRuleRepository(SupabaseTable):
    def __init__(self, client: Client) -> None:
        super().__init__(client, "alert_rules")

    def names(self, user_id: str) -> list[str]:
        return [r["name"] for r in self.rows(self.table().select("name").eq("user_id", user_id).order("name"))]

    def add(self, user_id: str, name: str) -> None:
        if name in self.names(user_id):
            return
        self.run(self.table().insert({"user_id": user_id, "name": name}))

    def remove(self, user_id: str, name: str) -> None:
        self.run(self.table().delete().eq("user_id", user_id).ilike("name", name))
