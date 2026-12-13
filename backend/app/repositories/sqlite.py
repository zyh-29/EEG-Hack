"""Local SQLite database used when STORAGE_MODE=local.

The schema mirrors supabase/migrations/001_initial_schema.sql closely enough
that services behave identically in both modes.
"""

from __future__ import annotations

import json
import logging
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from app.repositories.base import Row

logger = logging.getLogger(__name__)

SCHEMA = """
CREATE TABLE IF NOT EXISTS camera_landmarks (
    user_id TEXT NOT NULL, environment_id TEXT NOT NULL, metadata TEXT NOT NULL,
    PRIMARY KEY(user_id, environment_id)
);
CREATE TABLE IF NOT EXISTS camera_drafts (
    user_id TEXT NOT NULL, environment_id TEXT NOT NULL,
    revision INTEGER NOT NULL, metadata TEXT NOT NULL,
    PRIMARY KEY(user_id, environment_id)
);
CREATE TABLE IF NOT EXISTS camera_calibrations (
    user_id TEXT NOT NULL,
    environment_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    metadata TEXT NOT NULL,
    PRIMARY KEY (user_id, environment_id, device_id)
);

CREATE TABLE IF NOT EXISTS objects (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT,
    color TEXT,
    description TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_objects_user_name ON objects (user_id, lower(name));

CREATE TABLE IF NOT EXISTS frames (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    storage_path TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    location_name TEXT,
    width INTEGER NOT NULL CHECK (width > 0),
    height INTEGER NOT NULL CHECK (height > 0),
    processing_status TEXT NOT NULL DEFAULT 'pending',
    metadata TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    UNIQUE (id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_frames_user_captured ON frames (user_id, captured_at DESC);

CREATE TABLE IF NOT EXISTS observations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    object_id TEXT NOT NULL,
    frame_id TEXT NOT NULL,
    location_description TEXT,
    nearby_objects TEXT NOT NULL DEFAULT '[]',
    bounding_box TEXT,
    confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
    source TEXT NOT NULL DEFAULT 'manual',
    observed_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (object_id, user_id) REFERENCES objects (id, user_id) ON DELETE CASCADE,
    FOREIGN KEY (frame_id, user_id) REFERENCES frames (id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_obs_user_object_time ON observations (user_id, object_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_obs_frame ON observations (frame_id);
CREATE INDEX IF NOT EXISTS idx_obs_user_time ON observations (user_id, observed_at DESC);

CREATE TABLE IF NOT EXISTS search_history (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    query TEXT NOT NULL,
    response TEXT,
    related_observation_ids TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_search_user_time ON search_history (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS item_samples (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    embedding TEXT NOT NULL,
    model TEXT NOT NULL,
    storage_path TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'photo',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_item_samples_user ON item_samples (user_id, lower(name));

CREATE TABLE IF NOT EXISTS alert_rules (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_alert_rules_user_name ON alert_rules (user_id, lower(name));

-- Membership tiers (Whop). One row per Whop membership; the user's tier is the
-- highest tier among their valid rows.
CREATE TABLE IF NOT EXISTS whop_memberships (
    membership_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    tier TEXT NOT NULL,
    status TEXT NOT NULL,
    plan_id TEXT,
    whop_user_id TEXT,
    current_period_end TEXT,
    cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
    manage_url TEXT,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_whop_memberships_user ON whop_memberships (user_id);

CREATE TABLE IF NOT EXISTS question_usage (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_question_usage_user_time ON question_usage (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS watchlist (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_watchlist_user_name ON watchlist (user_id, lower(name));

-- Free trial start per account (3 days of Business by default, then a paid plan).
CREATE TABLE IF NOT EXISTS account_trials (
    user_id TEXT PRIMARY KEY,
    started_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_events (
    id TEXT PRIMARY KEY,
    type TEXT,
    received_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shelves (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    camera_name TEXT,
    product TEXT NOT NULL,
    zone TEXT NOT NULL,
    low_at INTEGER NOT NULL,
    full_path TEXT,
    empty_path TEXT,
    status TEXT,
    level INTEGER,
    checked_at TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shelves_user ON shelves (user_id, created_at);

CREATE TABLE IF NOT EXISTS stock_events (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    shelf_id TEXT NOT NULL REFERENCES shelves (id) ON DELETE CASCADE,
    product TEXT NOT NULL,
    camera_name TEXT,
    status TEXT NOT NULL,
    level INTEGER NOT NULL,
    at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stock_events_user_at ON stock_events (user_id, at DESC);

-- Suggestions (Pro): one row per run (the whole result as JSON), and every
-- bestseller rank seen, so the next run can tell which products are climbing.
CREATE TABLE IF NOT EXISTS suggestion_runs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_suggestion_runs_user ON suggestion_runs (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS suggestion_ranks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    product_key TEXT NOT NULL,
    source TEXT NOT NULL,
    rank INTEGER NOT NULL,
    seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_suggestion_ranks_user_key ON suggestion_ranks (user_id, product_key, seen_at);
"""

JSON_COLUMNS = {"metadata", "nearby_objects", "bounding_box", "related_observation_ids", "embedding", "zone"}


class LocalDatabase:
    def __init__(self, path: Path) -> None:
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as conn:
            conn.executescript(SCHEMA)
        logger.info("Local SQLite database ready at %s", path)

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.path, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def ping(self) -> None:
        with self.connect() as conn:
            conn.execute("SELECT 1").fetchone()

    # --- helpers -----------------------------------------------------------
    def fetch_all(self, sql: str, params: tuple[Any, ...] = ()) -> list[Row]:
        with self.connect() as conn:
            return [decode_row(r) for r in conn.execute(sql, params).fetchall()]

    def fetch_one(self, sql: str, params: tuple[Any, ...] = ()) -> Row | None:
        with self.connect() as conn:
            row = conn.execute(sql, params).fetchone()
            return decode_row(row) if row else None

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> int:
        with self.connect() as conn:
            return conn.execute(sql, params).rowcount

    def insert(self, table: str, row: Row) -> Row:
        self.insert_many(table, [row])
        return row

    def insert_many(self, table: str, rows: list[Row]) -> list[Row]:
        if not rows:
            return []
        columns = list(rows[0].keys())
        sql = (
            f"INSERT INTO {table} ({', '.join(columns)}) "
            f"VALUES ({', '.join('?' for _ in columns)})"
        )
        with self.connect() as conn:  # single transaction
            conn.executemany(sql, [tuple(encode(c, r[c]) for c in columns) for r in rows])
        return rows


def encode(column: str, value: Any) -> Any:
    if column in JSON_COLUMNS and value is not None:
        return json.dumps(value)
    return value


def decode_row(row: sqlite3.Row) -> Row:
    out: Row = {}
    for key in row.keys():
        value = row[key]
        if key in JSON_COLUMNS and isinstance(value, str):
            value = json.loads(value)
        out[key] = value
    return out


def placeholders(n: int) -> str:
    return ", ".join("?" for _ in range(n))
