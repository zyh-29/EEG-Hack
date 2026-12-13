"""Captured camera frames (table: frames)."""

from __future__ import annotations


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

    @staticmethod
    def _filter(user_id: str, device: str | None, object_id: str | None) -> tuple[str, tuple]:
        clause, args = "", ()
        if device == "manual":
            clause = " AND json_extract(metadata, '$.device_id') IS NULL"
        elif device is not None:
            clause, args = " AND json_extract(metadata, '$.device_id') = ?", (device,)
        if object_id is not None:
            clause += " AND id IN (SELECT frame_id FROM observations WHERE user_id = ? AND object_id = ?)"
            args = (*args, user_id, object_id)
        return clause, args

    def list(
        self, user_id: str, limit: int, offset: int, device: str | None = None, object_id: str | None = None
    ) -> list[Row]:
        clause, args = self._filter(user_id, device, object_id)
        return self.db.fetch_all(
            f"SELECT * FROM frames WHERE user_id = ?{clause} "
            "ORDER BY captured_at DESC, created_at DESC LIMIT ? OFFSET ?",
            (user_id, *args, limit, offset),
        )

    def count(self, user_id: str, device: str | None = None, object_id: str | None = None) -> int:
        clause, args = self._filter(user_id, device, object_id)
        row = self.db.fetch_one(
            f"SELECT COUNT(*) AS n FROM frames WHERE user_id = ?{clause}", (user_id, *args)
        )
        return int(row["n"]) if row else 0

    def sources(self, user_id: str) -> list[Row]:
        """One row per camera (device_id NULL = manual captures): count, latest name."""
        return self.db.fetch_all(
            "SELECT json_extract(metadata, '$.device_id') AS device_id, COUNT(*) AS frames, "
            "MAX(captured_at) AS last_captured_at, "
            "(SELECT json_extract(f2.metadata, '$.camera_name') FROM frames f2 "
            "  WHERE f2.user_id = frames.user_id "
            "  AND json_extract(f2.metadata, '$.device_id') IS json_extract(frames.metadata, '$.device_id') "
            "  AND json_extract(f2.metadata, '$.camera_name') IS NOT NULL "
            "  ORDER BY f2.captured_at DESC LIMIT 1) AS camera_name "
            "FROM frames WHERE user_id = ? GROUP BY json_extract(metadata, '$.device_id') "
            "ORDER BY last_captured_at DESC",
            (user_id,),
        )

    def update_status(self, user_id: str, frame_id: str, status: str) -> None:
        self.db.execute(
            "UPDATE frames SET processing_status = ? WHERE user_id = ? AND id = ?",
            (status, user_id, frame_id),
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

    def _select(self, columns: str, user_id: str, device: str | None, object_id: str | None, **options):
        # The inner join keeps only frames with a sighting of the object.
        join = ", observations!inner(object_id)" if object_id else ""
        query = self.table().select(columns + join, **options).eq("user_id", user_id)
        if object_id:
            query = query.eq("observations.object_id", object_id)
        if device == "manual":
            query = query.is_("metadata->>device_id", "null")
        elif device is not None:
            query = query.eq("metadata->>device_id", device)
        return query

    def list(
        self, user_id: str, limit: int, offset: int, device: str | None = None, object_id: str | None = None
    ) -> list[Row]:
        return self.rows(
            self._select("*", user_id, device, object_id)
            .order("captured_at", desc=True)
            .order("created_at", desc=True)
            .range(offset, offset + limit - 1)
        )

    def count(self, user_id: str, device: str | None = None, object_id: str | None = None) -> int:
        result = self.run(self._select("id", user_id, device, object_id, count="exact").limit(1))
        return int(result.count or 0)

    def sources(self, user_id: str) -> list[Row]:
        # Hackathon-scale: reduce in Python (newest first, so the first name seen wins).
        rows = self.rows(
            self.table()
            .select("captured_at, metadata")
            .eq("user_id", user_id)
            .order("captured_at", desc=True)
        )
        out: dict[str | None, Row] = {}
        for r in rows:
            meta = r.get("metadata") or {}
            key = meta.get("device_id")
            entry = out.setdefault(
                key, {"device_id": key, "frames": 0, "last_captured_at": r["captured_at"], "camera_name": None}
            )
            entry["frames"] += 1
            if entry["camera_name"] is None and meta.get("camera_name"):
                entry["camera_name"] = meta["camera_name"]
        return list(out.values())

    def update_status(self, user_id: str, frame_id: str, status: str) -> None:
        self.run(
            self.table()
            .update({"processing_status": status})
            .eq("user_id", user_id)
            .eq("id", frame_id)
        )

    def delete(self, user_id: str, frame_id: str) -> bool:
        # Observations are removed by ON DELETE CASCADE.
        data = self.rows(self.table().delete().eq("user_id", user_id).eq("id", frame_id))
        return len(data) > 0
