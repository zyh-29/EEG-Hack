"""Memberships, question usage, the watchlist and processed webhook ids."""

from __future__ import annotations

import uuid
from typing import Protocol

from supabase import Client

from app.repositories.base import Row, utc_now_iso
from app.repositories.sqlite import LocalDatabase
from app.repositories.supabase_base import SupabaseTable

MEMBERSHIP_COLUMNS = (
    "membership_id", "user_id", "tier", "status", "plan_id", "whop_user_id",
    "current_period_end", "cancel_at_period_end", "manage_url", "updated_at",
)


class BillingRepository(Protocol):
    def upsert_membership(self, row: Row) -> None: ...
    def get_membership(self, membership_id: str) -> Row | None: ...
    def memberships_for_user(self, user_id: str) -> list[Row]: ...
    def delete_membership(self, membership_id: str) -> None: ...
    def record_question(self, user_id: str) -> None: ...
    def question_times_since(self, user_id: str, since_iso: str) -> list[str]: ...
    def watchlist(self, user_id: str) -> list[str]: ...
    def watchlist_add(self, user_id: str, name: str) -> None: ...
    def watchlist_remove(self, user_id: str, name: str) -> None: ...
    def all_user_ids(self) -> set[str]: ...
    def trial_start(self, user_id: str, now_iso: str) -> str:
        """When the user's free trial started (recorded as `now_iso` the first time)."""
        ...
    def set_trial_start(self, user_id: str, started_iso: str) -> None: ...
    def mark_webhook(self, event_id: str, event_type: str) -> bool:
        """True the first time an event id is seen (False = duplicate delivery)."""
        ...


class SQLiteBillingRepository:
    def __init__(self, db: LocalDatabase) -> None:
        self.db = db

    def upsert_membership(self, row: Row) -> None:
        row = {c: row.get(c) for c in MEMBERSHIP_COLUMNS}
        row["cancel_at_period_end"] = 1 if row["cancel_at_period_end"] else 0
        row["updated_at"] = row["updated_at"] or utc_now_iso()
        cols = ", ".join(MEMBERSHIP_COLUMNS)
        marks = ", ".join("?" for _ in MEMBERSHIP_COLUMNS)
        updates = ", ".join(f"{c} = excluded.{c}" for c in MEMBERSHIP_COLUMNS[1:])
        self.db.execute(
            f"INSERT INTO whop_memberships ({cols}) VALUES ({marks}) "
            f"ON CONFLICT (membership_id) DO UPDATE SET {updates}",
            tuple(row[c] for c in MEMBERSHIP_COLUMNS),
        )

    def get_membership(self, membership_id: str) -> Row | None:
        row = self.db.fetch_one("SELECT * FROM whop_memberships WHERE membership_id = ?", (membership_id,))
        if row:
            row["cancel_at_period_end"] = bool(row["cancel_at_period_end"])
        return row

    def memberships_for_user(self, user_id: str) -> list[Row]:
        rows = self.db.fetch_all(
            "SELECT * FROM whop_memberships WHERE user_id = ? ORDER BY updated_at DESC", (user_id,)
        )
        for r in rows:
            r["cancel_at_period_end"] = bool(r["cancel_at_period_end"])
        return rows

    def delete_membership(self, membership_id: str) -> None:
        self.db.execute("DELETE FROM whop_memberships WHERE membership_id = ?", (membership_id,))

    def record_question(self, user_id: str) -> None:
        self.db.execute(
            "INSERT INTO question_usage (id, user_id, created_at) VALUES (?, ?, ?)",
            (str(uuid.uuid4()), user_id, utc_now_iso()),
        )

    def question_times_since(self, user_id: str, since_iso: str) -> list[str]:
        rows = self.db.fetch_all(
            "SELECT created_at FROM question_usage WHERE user_id = ? AND created_at >= ? ORDER BY created_at",
            (user_id, since_iso),
        )
        return [r["created_at"] for r in rows]

    def watchlist(self, user_id: str) -> list[str]:
        rows = self.db.fetch_all("SELECT name FROM watchlist WHERE user_id = ? ORDER BY created_at", (user_id,))
        return [r["name"] for r in rows]

    def watchlist_add(self, user_id: str, name: str) -> None:
        self.db.execute(
            "INSERT OR IGNORE INTO watchlist (id, user_id, name, created_at) VALUES (?, ?, ?, ?)",
            (str(uuid.uuid4()), user_id, name, utc_now_iso()),
        )

    def watchlist_remove(self, user_id: str, name: str) -> None:
        self.db.execute("DELETE FROM watchlist WHERE user_id = ? AND lower(name) = lower(?)", (user_id, name))

    def all_user_ids(self) -> set[str]:
        rows = self.db.fetch_all("SELECT DISTINCT user_id FROM whop_memberships")
        return {r["user_id"] for r in rows}

    def trial_start(self, user_id: str, now_iso: str) -> str:
        self.db.execute(
            "INSERT OR IGNORE INTO account_trials (user_id, started_at) VALUES (?, ?)", (user_id, now_iso)
        )
        row = self.db.fetch_one("SELECT started_at FROM account_trials WHERE user_id = ?", (user_id,))
        return row["started_at"] if row else now_iso

    def set_trial_start(self, user_id: str, started_iso: str) -> None:
        self.db.execute(
            "INSERT INTO account_trials (user_id, started_at) VALUES (?, ?) "
            "ON CONFLICT (user_id) DO UPDATE SET started_at = excluded.started_at",
            (user_id, started_iso),
        )

    def mark_webhook(self, event_id: str, event_type: str) -> bool:
        return (
            self.db.execute(
                "INSERT OR IGNORE INTO webhook_events (id, type, received_at) VALUES (?, ?, ?)",
                (event_id, event_type, utc_now_iso()),
            )
            == 1
        )


class SupabaseBillingRepository:
    def __init__(self, client: Client) -> None:
        self.memberships = SupabaseTable(client, "whop_memberships")
        self.usage = SupabaseTable(client, "question_usage")
        self.watch = SupabaseTable(client, "watchlist")
        self.events = SupabaseTable(client, "webhook_events")
        self.trials = SupabaseTable(client, "account_trials")

    def upsert_membership(self, row: Row) -> None:
        row = {c: row.get(c) for c in MEMBERSHIP_COLUMNS}
        row["cancel_at_period_end"] = bool(row["cancel_at_period_end"])
        row["updated_at"] = row["updated_at"] or utc_now_iso()
        self.memberships.run(self.memberships.table().upsert(row, on_conflict="membership_id"))

    def get_membership(self, membership_id: str) -> Row | None:
        return self.memberships.first(
            self.memberships.table().select("*").eq("membership_id", membership_id)
        )

    def memberships_for_user(self, user_id: str) -> list[Row]:
        return self.memberships.rows(
            self.memberships.table().select("*").eq("user_id", user_id).order("updated_at", desc=True)
        )

    def delete_membership(self, membership_id: str) -> None:
        self.memberships.run(self.memberships.table().delete().eq("membership_id", membership_id))

    def record_question(self, user_id: str) -> None:
        self.usage.run(self.usage.table().insert({"user_id": user_id, "created_at": utc_now_iso()}))

    def question_times_since(self, user_id: str, since_iso: str) -> list[str]:
        rows = self.usage.rows(
            self.usage.table().select("created_at").eq("user_id", user_id).gte("created_at", since_iso).order("created_at")
        )
        return [r["created_at"] for r in rows]

    def watchlist(self, user_id: str) -> list[str]:
        return [r["name"] for r in self.watch.rows(self.watch.table().select("name").eq("user_id", user_id).order("created_at"))]

    def watchlist_add(self, user_id: str, name: str) -> None:
        if name.lower() in {n.lower() for n in self.watchlist(user_id)}:
            return
        self.watch.run(self.watch.table().insert({"user_id": user_id, "name": name}))

    def watchlist_remove(self, user_id: str, name: str) -> None:
        self.watch.run(self.watch.table().delete().eq("user_id", user_id).ilike("name", name))

    def all_user_ids(self) -> set[str]:
        return {r["user_id"] for r in self.memberships.rows(self.memberships.table().select("user_id"))}

    def trial_start(self, user_id: str, now_iso: str) -> str:
        row = self.trials.first(self.trials.table().select("started_at").eq("user_id", user_id))
        if row:
            return row["started_at"]
        self.trials.run(
            self.trials.table().upsert({"user_id": user_id, "started_at": now_iso}, on_conflict="user_id", ignore_duplicates=True)
        )
        row = self.trials.first(self.trials.table().select("started_at").eq("user_id", user_id))
        return row["started_at"] if row else now_iso

    def set_trial_start(self, user_id: str, started_iso: str) -> None:
        self.trials.run(self.trials.table().upsert({"user_id": user_id, "started_at": started_iso}, on_conflict="user_id"))

    def mark_webhook(self, event_id: str, event_type: str) -> bool:
        if self.events.first(self.events.table().select("id").eq("id", event_id)):
            return False
        self.events.run(self.events.table().insert({"id": event_id, "type": event_type}))
        return True
