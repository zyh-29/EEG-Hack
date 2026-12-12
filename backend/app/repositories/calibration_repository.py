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
