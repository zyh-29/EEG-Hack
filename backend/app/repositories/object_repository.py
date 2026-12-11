"""Persistent identities of physical objects (table: objects)."""

from __future__ import annotations

from supabase import Client

from app.repositories.base import Row, utc_now_iso
from app.repositories.sqlite import LocalDatabase
from app.repositories.supabase_base import SupabaseTable, escape_like


class SQLiteObjectRepository:
    def __init__(self, db: LocalDatabase) -> None:
        self.db = db

    def list(self, user_id: str) -> list[Row]:
        return self.db.fetch_all(
            "SELECT * FROM objects WHERE user_id = ? ORDER BY updated_at DESC", (user_id,)
        )

    def get(self, user_id: str, object_id: str) -> Row | None:
        return self.db.fetch_one(
            "SELECT * FROM objects WHERE user_id = ? AND id = ?", (user_id, object_id)
        )

    def find_by_name(self, user_id: str, name: str) -> Row | None:
        return self.db.fetch_one(
            "SELECT * FROM objects WHERE user_id = ? AND lower(name) = lower(?) "
            "ORDER BY created_at LIMIT 1",
            (user_id, name.strip()),
        )

    def create(self, row: Row) -> Row:
        return self.db.insert("objects", row)

    def touch(self, user_id: str, object_id: str) -> None:
        self.db.execute(
            "UPDATE objects SET updated_at = ? WHERE user_id = ? AND id = ?",
            (utc_now_iso(), user_id, object_id),
        )

    def delete_orphans(self, user_id: str) -> int:
        return self.db.execute(
            "DELETE FROM objects WHERE user_id = ? AND NOT EXISTS "
            "(SELECT 1 FROM observations o WHERE o.object_id = objects.id)",
            (user_id,),
        )

    def count(self, user_id: str) -> int:
        row = self.db.fetch_one("SELECT COUNT(*) AS n FROM objects WHERE user_id = ?", (user_id,))
        return int(row["n"]) if row else 0


class SupabaseObjectRepository(SupabaseTable):
    def __init__(self, client: Client) -> None:
        super().__init__(client, "objects")

    def list(self, user_id: str) -> list[Row]:
        return self.rows(
            self.table().select("*").eq("user_id", user_id).order("updated_at", desc=True)
        )

    def get(self, user_id: str, object_id: str) -> Row | None:
        return self.first(self.table().select("*").eq("user_id", user_id).eq("id", object_id))

    def find_by_name(self, user_id: str, name: str) -> Row | None:
        # ilike without wildcards == case-insensitive equality
        return self.first(
            self.table()
            .select("*")
            .eq("user_id", user_id)
            .ilike("name", escape_like(name.strip()))
            .order("created_at")
        )

    def create(self, row: Row) -> Row:
        data = self.rows(self.table().insert(row))
        return data[0] if data else row

    def touch(self, user_id: str, object_id: str) -> None:
        # updated_at is maintained by a trigger; writing it explicitly is harmless.
        self.run(
            self.table()
            .update({"updated_at": utc_now_iso()})
            .eq("user_id", user_id)
            .eq("id", object_id)
        )

    def delete_orphans(self, user_id: str) -> int:
        object_ids = {r["id"] for r in self.rows(self.table().select("id").eq("user_id", user_id))}
        if not object_ids:
            return 0
        observed = {
            r["object_id"]
            for r in self.rows(
                self.client.table("observations").select("object_id").eq("user_id", user_id)
            )
        }
        orphans = sorted(object_ids - observed)
        if orphans:
            self.run(self.table().delete().eq("user_id", user_id).in_("id", orphans))
        return len(orphans)

    def count(self, user_id: str) -> int:
        result = self.run(
            self.table().select("id", count="exact").eq("user_id", user_id).limit(1)
        )
        return int(result.count or 0)
