"""Per-user Bilt state kept on the server: MCP tokens, the last card check, cached
member info, and Restock orders and "running low" flags.

A JSON file under LOCAL_DATA_DIR (bilt.json, owner-only permissions). Tokens never
leave the backend: the API returns what the tokens let us read, not the tokens.
"""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any


class BiltStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()
        self._data: dict[str, dict[str, Any]] | None = None

    def _load(self) -> dict[str, dict[str, Any]]:
        if self._data is None:
            try:
                self._data = json.loads(self.path.read_text("utf-8"))
            except (FileNotFoundError, ValueError):
                self._data = {}
        return self._data

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._data, indent=1, default=str), "utf-8")
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        tmp.replace(self.path)

    def get(self, user_id: str) -> dict[str, Any]:
        with self._lock:
            return json.loads(json.dumps(self._load().get(user_id, {}), default=str))

    def update(self, user_id: str, **parts: Any) -> dict[str, Any]:
        """Set top-level keys for one user (None removes a key)."""
        with self._lock:
            data = self._load()
            user = data.setdefault(user_id, {})
            for key, value in parts.items():
                if value is None:
                    user.pop(key, None)
                else:
                    user[key] = value
            self._save()
            return json.loads(json.dumps(user, default=str))

    def find_pending(self, state: str) -> tuple[str, dict[str, Any]] | None:
        """The user whose sign-in is waiting for this OAuth `state`."""
        with self._lock:
            for user_id, user in self._load().items():
                pending = user.get("pending") or {}
                if pending.get("state") == state:
                    return user_id, dict(pending)
        return None

    def delete_user(self, user_id: str) -> None:
        with self._lock:
            if self._load().pop(user_id, None) is not None:
                self._save()
