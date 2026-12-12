"""Frame image storage: local filesystem (dev) or Supabase Storage (private bucket).

The database stores only the storage path, never raw bytes or public URLs.
Paths look like: {user_id}/{yyyy}/{mm}/{dd}/{frame_id}.{ext}
"""

from __future__ import annotations

import logging
import shutil
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol
from uuid import UUID

from app.core.config import Settings
from app.core.errors import ConfigurationError, NotFoundError, StorageError
from app.core.supabase import get_supabase_client

logger = logging.getLogger(__name__)


def build_frame_path(user_id: str, frame_id: str, captured_at: datetime, extension: str) -> str:
    ts = captured_at.astimezone(UTC)
    return f"{user_id}/{ts:%Y}/{ts:%m}/{ts:%d}/{frame_id}.{extension}"


class StorageService(Protocol):
    mode: str

    def upload(self, path: str, data: bytes, content_type: str) -> None: ...
    def download(self, path: str) -> bytes: ...
    def delete(self, path: str) -> None: ...
    def delete_user(self, user_id: str) -> None:
        """Every file of a user (all paths start with the user id)."""
        ...
    def image_urls(self, frames: list[dict[str, Any]]) -> dict[str, str]:
        """Map frame id -> URL the browser can load (signed URL or API route)."""
        ...
    def ping(self) -> None: ...


class LocalStorageService:
    """Stores images under LOCAL_DATA_DIR/frames. Served via GET /api/memories/{id}/image."""

    mode = "local"

    def __init__(self, root: Path) -> None:
        self.root = (root / "frames").resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def _resolve(self, path: str) -> Path:
        full = (self.root / path).resolve()
        if not full.is_relative_to(self.root):
            raise StorageError("Invalid storage path.")
        return full

    def upload(self, path: str, data: bytes, content_type: str) -> None:
        target = self._resolve(path)
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.with_suffix(target.suffix + ".tmp")
            tmp.write_bytes(data)
            tmp.replace(target)  # atomic on POSIX
        except OSError as exc:
            raise StorageError(f"Could not save image locally: {exc}") from exc

    def download(self, path: str) -> bytes:
        target = self._resolve(path)
        if not target.is_file():
            raise NotFoundError("Image file not found.")
        return target.read_bytes()

    def delete(self, path: str) -> None:
        try:
            self._resolve(path).unlink(missing_ok=True)
        except OSError as exc:
            raise StorageError(f"Could not delete image: {exc}") from exc

    def delete_user(self, user_id: str) -> None:
        folder = self._resolve(str(UUID(user_id)))  # only ever one user's own folder
        try:
            if folder.is_dir():
                shutil.rmtree(folder)
        except OSError as exc:
            raise StorageError(f"Could not delete images: {exc}") from exc

    def image_urls(self, frames: list[dict[str, Any]]) -> dict[str, str]:
        # Relative API path; the frontend prefixes NEXT_PUBLIC_API_URL.
        return {f["id"]: f"/api/memories/{f['id']}/image" for f in frames}

    def ping(self) -> None:
        probe = self.root / ".write-test"
        probe.write_text("ok")
        probe.unlink()


class SupabaseStorageService:
    """Private Supabase Storage bucket; browser access only via short-lived signed URLs."""

    mode = "supabase"

    def __init__(self, settings: Settings) -> None:
        self.client = get_supabase_client(settings.supabase_url, settings.supabase_service_role_key)
        self.bucket_name = settings.supabase_storage_bucket
        self.ttl = settings.signed_url_ttl_seconds

    def _bucket(self) -> Any:
        return self.client.storage.from_(self.bucket_name)

    def upload(self, path: str, data: bytes, content_type: str) -> None:
        try:
            self._bucket().upload(
                path, data, file_options={"content-type": content_type, "upsert": "false"}
            )
        except Exception as exc:
            logger.exception("Supabase upload failed for %s", path)
            raise StorageError(f"Upload to Supabase Storage failed: {exc}") from exc

    def download(self, path: str) -> bytes:
        try:
            return bytes(self._bucket().download(path))
        except Exception as exc:
            raise StorageError(f"Download from Supabase Storage failed: {exc}") from exc

    def delete(self, path: str) -> None:
        try:
            self._bucket().remove([path])
        except Exception as exc:
            raise StorageError(f"Delete from Supabase Storage failed: {exc}") from exc

    def delete_user(self, user_id: str) -> None:
        try:
            self._delete_folder(str(UUID(user_id)))
        except Exception as exc:
            raise StorageError(f"Delete from Supabase Storage failed: {exc}") from exc

    def _delete_folder(self, folder: str) -> None:
        offset = 0  # skips subfolders, which stay listed until they are emptied
        folders: list[str] = []
        while entries := self._bucket().list(folder, {"limit": 100, "offset": offset}):
            files = [f"{folder}/{e['name']}" for e in entries if e.get("id")]
            subfolders = [f"{folder}/{e['name']}" for e in entries if not e.get("id")]
            folders += subfolders
            offset += len(subfolders)
            if files:
                self._bucket().remove(files)
        for sub in folders:
            self._delete_folder(sub)

    def image_urls(self, frames: list[dict[str, Any]]) -> dict[str, str]:
        if not frames:
            return {}
        by_path = {f["storage_path"]: f["id"] for f in frames}
        try:
            signed = self._bucket().create_signed_urls(list(by_path), self.ttl)
        except Exception:
            logger.exception("Could not create signed URLs")
            return {}
        urls: dict[str, str] = {}
        for item in signed:
            url = item.get("signedURL") or item.get("signedUrl")
            frame_id = by_path.get(item.get("path") or "")
            if url and frame_id and not item.get("error"):
                urls[frame_id] = url
        return urls

    def ping(self) -> None:
        self.client.storage.get_bucket(self.bucket_name)


def build_storage_service(settings: Settings) -> StorageService:
    if settings.storage_mode == "local":
        return LocalStorageService(settings.local_data_dir)
    if not settings.supabase_configured:
        raise ConfigurationError(
            "STORAGE_MODE=supabase requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY."
        )
    return SupabaseStorageService(settings)
