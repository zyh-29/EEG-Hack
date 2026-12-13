"""Individual sightings of objects (table: observations).

Observations are append-only: when an object moves, a new row is inserted and
previous sightings are kept as history. Only the user changes one: to fix its
label, confirm it, or remove it.
"""

from __future__ import annotations


from supabase import Client

from app.repositories.base import Row
from app.repositories.sqlite import LocalDatabase, placeholders
from app.repositories.supabase_base import SupabaseTable

_SELECT_WITH_NAME = (
    "SELECT o.*, obj.name AS object_name FROM observations o "
    "JOIN objects obj ON obj.id = o.object_id"
)


class SQLiteObservationRepository:
    def __init__(self, db: LocalDatabase) -> None:
        self.db = db

    def create_many(self, rows: list[Row]) -> list[Row]:
        return self.db.insert_many("observations", rows)

    def get(self, user_id: str, observation_id: str) -> Row | None:
        return self.db.fetch_one(f"{_SELECT_WITH_NAME} WHERE o.user_id = ? AND o.id = ?", (user_id, observation_id))

    def set_object(self, user_id: str, observation_id: str, object_id: str) -> None:
        self.db.execute(
            "UPDATE observations SET object_id = ? WHERE user_id = ? AND id = ?",
            (object_id, user_id, observation_id),
        )

    def confirm(self, user_id: str, observation_id: str) -> None:
        self.db.execute(
            "UPDATE observations SET confidence = 1.0 WHERE user_id = ? AND id = ?", (user_id, observation_id)
        )

    def delete(self, user_id: str, observation_id: str) -> None:
        self.db.execute("DELETE FROM observations WHERE user_id = ? AND id = ?", (user_id, observation_id))

    def list_for_frames(self, user_id: str, frame_ids: list[str]) -> list[Row]:
        if not frame_ids:
            return []
        return self.db.fetch_all(
            f"{_SELECT_WITH_NAME} WHERE o.user_id = ? AND o.frame_id IN "
            f"({placeholders(len(frame_ids))}) ORDER BY o.confidence DESC",
            (user_id, *frame_ids),
        )

    def list_for_object(self, user_id: str, object_id: str) -> list[Row]:
        return self.db.fetch_all(
            f"{_SELECT_WITH_NAME} WHERE o.user_id = ? AND o.object_id = ? "
            "ORDER BY o.observed_at ASC, o.created_at ASC",
            (user_id, object_id),
        )

    def summaries(self, user_id: str) -> dict[str, tuple[Row, int]]:
        rows = self.db.fetch_all(
            "SELECT * FROM ("
            "  SELECT o.*, obj.name AS object_name,"
            "    ROW_NUMBER() OVER (PARTITION BY o.object_id"
            "      ORDER BY o.observed_at DESC, o.created_at DESC) AS rn,"
            "    COUNT(*) OVER (PARTITION BY o.object_id) AS n"
            f"  FROM observations o JOIN objects obj ON obj.id = o.object_id"
            "  WHERE o.user_id = ?"
            ") WHERE rn = 1",
            (user_id,),
        )
        out: dict[str, tuple[Row, int]] = {}
        for row in rows:
            count = int(row.pop("n"))
            row.pop("rn", None)
            out[row["object_id"]] = (row, count)
        return out


class SupabaseObservationRepository(SupabaseTable):
    def __init__(self, client: Client) -> None:
        super().__init__(client, "observations")

    def _with_names(self, user_id: str, rows: list[Row]) -> list[Row]:
        ids = sorted({r["object_id"] for r in rows})
        if not ids:
            return rows
        names = {
            r["id"]: r["name"]
            for r in self.rows(
                self.client.table("objects").select("id,name").eq("user_id", user_id).in_("id", ids)
            )
        }
        for r in rows:
            r["object_name"] = names.get(r["object_id"])
        return rows

    def create_many(self, rows: list[Row]) -> list[Row]:
        if not rows:
            return []
        return self.rows(self.table().insert(rows)) or rows

    def get(self, user_id: str, observation_id: str) -> Row | None:
        row = self.first(self.table().select("*").eq("user_id", user_id).eq("id", observation_id))
        return self._with_names(user_id, [row])[0] if row else None

    def set_object(self, user_id: str, observation_id: str, object_id: str) -> None:
        self.run(self.table().update({"object_id": object_id}).eq("user_id", user_id).eq("id", observation_id))

    def confirm(self, user_id: str, observation_id: str) -> None:
        self.run(self.table().update({"confidence": 1.0}).eq("user_id", user_id).eq("id", observation_id))

    def delete(self, user_id: str, observation_id: str) -> None:
        self.run(self.table().delete().eq("user_id", user_id).eq("id", observation_id))

    def list_for_frames(self, user_id: str, frame_ids: list[str]) -> list[Row]:
        if not frame_ids:
            return []
        rows = self.rows(
            self.table()
            .select("*")
            .eq("user_id", user_id)
            .in_("frame_id", frame_ids)
            .order("confidence", desc=True)
        )
        return self._with_names(user_id, rows)

    def list_for_object(self, user_id: str, object_id: str) -> list[Row]:
        rows = self.rows(
            self.table()
            .select("*")
            .eq("user_id", user_id)
            .eq("object_id", object_id)
            .order("observed_at")
            .order("created_at")
        )
        return self._with_names(user_id, rows)

    def summaries(self, user_id: str) -> dict[str, tuple[Row, int]]:
        # Hackathon-scale: fetch and reduce in Python. Replace with a SQL view or
        # RPC (DISTINCT ON) once observation volume grows.
        rows = self.rows(
            self.table()
            .select("*")
            .eq("user_id", user_id)
            .order("observed_at", desc=True)
            .order("created_at", desc=True)
        )
        out: dict[str, tuple[Row, int]] = {}
        counts: dict[str, int] = {}
        for row in rows:
            oid = row["object_id"]
            counts[oid] = counts.get(oid, 0) + 1
            if oid not in out:
                out[oid] = (row, 0)
        self._with_names(user_id, [latest for latest, _ in out.values()])
        return {oid: (latest, counts[oid]) for oid, (latest, _) in out.items()}
