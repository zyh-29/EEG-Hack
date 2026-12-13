"""Suggestion runs and the ranks seen per product, so rank velocity works across
runs (tables: suggestion_runs, suggestion_ranks)."""

from __future__ import annotations

import json
from typing import Protocol

from supabase import Client

from app.repositories.base import Row
from app.repositories.sqlite import LocalDatabase
from app.repositories.supabase_base import SupabaseTable


class SuggestionRepository(Protocol):
    def save_run(self, user_id: str, run_id: str, status: str, data: dict, created_at: str) -> None: ...
    def get_run(self, user_id: str, run_id: str) -> dict | None: ...
    def latest_run(self, user_id: str, done_only: bool = False, mode: str | None = None) -> dict | None: ...
    def last_ranks(self, user_id: str, keys: list[str], since: str | None = None) -> dict[tuple[str, str], int]:
        """(product key, store) -> the most recent rank seen before now; with `since`
        (ISO time), the earliest rank seen since then, so a climb spans the window."""
        ...
    def add_ranks(self, rows: list[Row]) -> None: ...


class SQLiteSuggestionRepository:
    def __init__(self, db: LocalDatabase) -> None:
        self.db = db

    def save_run(self, user_id: str, run_id: str, status: str, data: dict, created_at: str) -> None:
        self.db.execute(
            "INSERT INTO suggestion_runs (id, user_id, status, data, created_at) VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT (id) DO UPDATE SET status = excluded.status, data = excluded.data",
            (run_id, user_id, status, json.dumps(data), created_at),
        )

    def get_run(self, user_id: str, run_id: str) -> dict | None:
        row = self.db.fetch_one("SELECT data FROM suggestion_runs WHERE user_id = ? AND id = ?", (user_id, run_id))
        return json.loads(row["data"]) if row else None

    def latest_run(self, user_id: str, done_only: bool = False, mode: str | None = None) -> dict | None:
        where = " AND status = 'done'" if done_only else ""
        params: tuple = (user_id,)
        if mode is not None:
            where += " AND COALESCE(json_extract(data, '$.mode'), 'all') = ?"
            params += (mode,)
        row = self.db.fetch_one(
            f"SELECT data FROM suggestion_runs WHERE user_id = ?{where} ORDER BY created_at DESC LIMIT 1", params
        )
        return json.loads(row["data"]) if row else None

    def last_ranks(self, user_id: str, keys: list[str], since: str | None = None) -> dict[tuple[str, str], int]:
        if not keys:
            return {}
        marks = ", ".join("?" for _ in keys)
        window = " AND seen_at >= ?" if since else ""
        order = "DESC" if since else "ASC"  # later rows win: the earliest in the window, or the latest overall
        rows = self.db.fetch_all(
            f"SELECT product_key, source, rank FROM suggestion_ranks WHERE user_id = ? AND product_key IN ({marks})"
            f"{window} ORDER BY seen_at {order}",
            (user_id, *keys, *([since] if since else [])),
        )
        return {(r["product_key"], r["source"]): r["rank"] for r in rows}

    def add_ranks(self, rows: list[Row]) -> None:
        self.db.insert_many("suggestion_ranks", rows)


class SupabaseSuggestionRepository(SupabaseTable):
    def __init__(self, client: Client) -> None:
        super().__init__(client, "suggestion_runs")

    def save_run(self, user_id: str, run_id: str, status: str, data: dict, created_at: str) -> None:
        self.run(
            self.table().upsert(
                {"id": run_id, "user_id": user_id, "status": status, "data": data, "created_at": created_at}
            )
        )

    def get_run(self, user_id: str, run_id: str) -> dict | None:
        row = self.first(self.table().select("data").eq("user_id", user_id).eq("id", run_id))
        return row["data"] if row else None

    def latest_run(self, user_id: str, done_only: bool = False, mode: str | None = None) -> dict | None:
        query = self.table().select("data").eq("user_id", user_id)
        if mode is not None:
            query = query.eq("data->>mode", mode)
        if done_only:
            query = query.eq("status", "done")
        row = self.first(query.order("created_at", desc=True))
        return row["data"] if row else None

    def last_ranks(self, user_id: str, keys: list[str], since: str | None = None) -> dict[tuple[str, str], int]:
        if not keys:
            return {}
        ranks = SupabaseTable(self.client, "suggestion_ranks")
        query = ranks.table().select("product_key, source, rank").eq("user_id", user_id).in_("product_key", keys)
        if since:
            query = query.gte("seen_at", since)
        rows = ranks.rows(query.order("seen_at", desc=bool(since)))
        return {(r["product_key"], r["source"]): r["rank"] for r in rows}

    def add_ranks(self, rows: list[Row]) -> None:
        if rows:
            self.run(self.client.table("suggestion_ranks").insert(rows))
