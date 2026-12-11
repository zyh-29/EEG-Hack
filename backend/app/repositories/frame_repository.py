"""Captured camera frames (table: frames)."""

from __future__ import annotations

import json
from typing import Any

from supabase import Client

from app.repositories.base import Row
from app.repositories.sqlite import LocalDatabase, placeholders
from app.repositories.supabase_base import SupabaseTable


class SQLiteFrameRepository:
    def __init__(self, db: LocalDatabase) -> None:
        self.db = db

    def create(self, row: Row) -> Row:
        return self.db.insert("frames", row)

    def get(self, user_id: str, frame_id: str) -> Row | None:
        return self.db.fetch_one(
            "SELECT * FROM frames WHERE user_id = ? AND id = ?", (user_id, frame_id)
        )

    def get_many(self, user_id: str, frame_ids: list[str]) -> dict[str, Row]:
        if not frame_ids:
            return {}
        rows = self.db.fetch_all(
            f"SELECT * FROM frames WHERE user_id = ? AND id IN ({placeholders(len(frame_ids))})",
            (user_id, *frame_ids),
        )
        return {r["id"]: r for r in rows}

    def list(self, user_id: str, limit: int, offset: int) -> list[Row]:
        return self.db.fetch_all(
            "SELECT * FROM frames WHERE user_id = ? ORDER BY captured_at DESC, created_at DESC "
            "LIMIT ? OFFSET ?",
            (user_id, limit, offset),
        )

    def count(self, user_id: str) -> int:
        row = self.db.fetch_one("SELECT COUNT(*) AS n FROM frames WHERE user_id = ?", (user_id,))
        return int(row["n"]) if row else 0

    def update_status(self, user_id: str, frame_id: str, status: str) -> None:
        self.db.execute(
            "UPDATE frames SET processing_status = ? WHERE user_id = ? AND id = ?",
            (status, user_id, frame_id),
        )

    def update_metadata(self, user_id: str, frame_id: str, metadata: dict[str, Any]) -> None:
        self.db.execute(
            "UPDATE frames SET metadata = ? WHERE user_id = ? AND id = ?",
            (json.dumps(metadata), user_id, frame_id),
        )

    def delete(self, user_id: str, frame_id: str) -> bool:
        return (
            self.db.execute("DELETE FROM frames WHERE user_id = ? AND id = ?", (user_id, frame_id))
            > 0
        )


class SupabaseFrameRepository(SupabaseTable):
    def __init__(self, client: Client) -> None:
        super().__init__(client, "frames")

    def create(self, row: Row) -> Row:
        data = self.rows(self.table().insert(row))
        return data[0] if data else row

    def get(self, user_id: str, frame_id: str) -> Row | None:
        return self.first(self.table().select("*").eq("user_id", user_id).eq("id", frame_id))

    def get_many(self, user_id: str, frame_ids: list[str]) -> dict[str, Row]:
        if not frame_ids:
            return {}
        rows = self.rows(self.table().select("*").eq("user_id", user_id).in_("id", frame_ids))
        return {r["id"]: r for r in rows}

    def list(self, user_id: str, limit: int, offset: int) -> list[Row]:
        return self.rows(
            self.table()
            .select("*")
            .eq("user_id", user_id)
            .order("captured_at", desc=True)
            .order("created_at", desc=True)
            .range(offset, offset + limit - 1)
        )

    def count(self, user_id: str) -> int:
        result = self.run(
            self.table().select("id", count="exact").eq("user_id", user_id).limit(1)
        )
        return int(result.count or 0)

    def update_status(self, user_id: str, frame_id: str, status: str) -> None:
        self.run(
            self.table()
            .update({"processing_status": status})
            .eq("user_id", user_id)
            .eq("id", frame_id)
        )

    def update_metadata(self, user_id: str, frame_id: str, metadata: dict[str, Any]) -> None:
        self.run(
            self.table().update({"metadata": metadata}).eq("user_id", user_id).eq("id", frame_id)
        )

    def delete(self, user_id: str, frame_id: str) -> bool:
        # Observations are removed by ON DELETE CASCADE.
        data = self.rows(self.table().delete().eq("user_id", user_id).eq("id", frame_id))
        return len(data) > 0
