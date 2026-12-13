"""Store a whole validated rig in one transaction, never three partial versions."""
import json

from app.repositories.sqlite import LocalDatabase


class CalibrationRepository:
    def __init__(self, db: LocalDatabase | None = None, client=None):
        self.db, self.client = db, client

    def load(self, user: str, environment: str) -> dict:
        if self.db:
            rows = self.db.fetch_all(
                "SELECT device_id, metadata FROM camera_calibrations WHERE user_id=? AND environment_id=?",
                (user, environment))
        else:
            rows = (self.client.table("camera_calibrations").select("device_id,metadata")
                    .eq("user_id", user).eq("environment_id", environment).execute().data)
        return {r["device_id"]: r["metadata"] for r in rows}

    def save(self, user: str, environment: str, profiles: dict):
        rows = [dict(user_id=user, environment_id=environment, device_id=d, metadata=p)
                for d, p in profiles.items()]
        if self.db:
            with self.db.connect() as conn:
                conn.executemany(
                    "INSERT INTO camera_calibrations(user_id,environment_id,device_id,metadata) VALUES (?,?,?,?) "
                    "ON CONFLICT(user_id,environment_id,device_id) DO UPDATE SET metadata=excluded.metadata",
                    [(user, environment, r["device_id"], json.dumps(r["metadata"], allow_nan=False)) for r in rows])
        else:
            self.client.table("camera_calibrations").upsert(
                rows, on_conflict="user_id,environment_id,device_id").execute()

    def references(self, user, env):
        if self.db:
            rows = self.db.fetch_all("SELECT metadata FROM camera_landmarks WHERE user_id=? AND environment_id=?",
                                     (user, env))
        else:
            rows = (self.client.table("camera_landmarks").select("metadata")
                    .eq("user_id", user).eq("environment_id", env).execute().data)
        return rows[0]["metadata"] if rows else {}

    def save_references(self, user, env, data):
        if self.db:
            with self.db.connect() as conn:
                conn.execute("INSERT OR REPLACE INTO camera_landmarks VALUES(?,?,?)",
                             (user, env, json.dumps(data, allow_nan=False)))
        else:
            self.client.table("camera_landmarks").upsert(
                dict(user_id=user, environment_id=env, metadata=data),
                on_conflict="user_id,environment_id").execute()

    def draft(self, user, env):
        if self.db:
            rows = self.db.fetch_all(
                "SELECT revision, metadata FROM camera_drafts WHERE user_id=? AND environment_id=?", (user, env))
        else:
            rows = (self.client.table("camera_drafts").select("revision,metadata")
                    .eq("user_id", user).eq("environment_id", env).execute().data)
        return (rows[0]["revision"], rows[0]["metadata"]) if rows else (0, {})

    def checkpoint(self, user, env, revision, metadata, promote=None):
        """Compare-and-swap. A discard retains a revision tombstone to reject late writes."""
        if promote is not None and (len(promote) != 3 or len({p["version"] for p in promote.values()}) != 1):
            raise ValueError("Only a complete rig can be promoted.")
        if not self.db:
            return self.client.rpc("checkpoint_camera_draft", {
                "owner_id": user, "room": env, "expected": revision,
                "payload": metadata, "profiles": promote,
            }).execute().data
        with self.db.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT revision FROM camera_drafts WHERE user_id=? AND environment_id=?",
                               (user, env)).fetchone()
            if (row[0] if row else 0) != revision:
                return False
            conn.execute("INSERT OR REPLACE INTO camera_drafts VALUES(?,?,?,?)",
                         (user, env, revision+1, json.dumps(metadata, allow_nan=False)))
            if promote:
                conn.executemany("INSERT OR REPLACE INTO camera_calibrations "
                                 "(user_id,environment_id,device_id,metadata) VALUES(?,?,?,?)",
                                 [(user, env, d, json.dumps(p, allow_nan=False)) for d, p in promote.items()])
        return True
