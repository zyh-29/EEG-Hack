"""Inventory: watch shelf areas and say when something runs low.

The user marks a shelf on a camera's view and takes two photos of it, full and
empty. From then on a background loop looks at each camera's newest frame every
few seconds:

  1. Skip shelves whose picture hasn't changed (costs almost nothing).
  2. Skip while someone stands in front of the shelf.
  3. Measure the level (see stock_level.py). If the picture fits neither photo,
     the camera was moved: report that instead of a wrong level.
  4. A new status (ok / low / empty) counts only after several readings in a row
     agree, so a hand or a passing cart never causes an alert.

Frames are never stored here; only the two reference photos, the level and a log
of status changes are.
"""

from __future__ import annotations

import asyncio
import io
import logging
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from datetime import UTC, datetime
from statistics import median

import numpy as np
from PIL import Image

from app.core.config import Settings
from app.core.errors import ConfigurationError, ConflictError, NotFoundError
from app.repositories import Repositories
from app.repositories.base import Row, to_iso, utc_now_iso
from app.schemas.inventory import (
    Inventory,
    PhotoKind,
    ShelfCreate,
    ShelfOut,
    ShelfState,
    ShelfUpdate,
    StockEvent,
    StockEvents,
    StockStatus,
)
from app.schemas.observations import BoundingBox
from app.services.item_recognizer import ItemRecognizer, crop
from app.services.stock_level import ShelfReference, grid_for
from app.services.storage_service import StorageService
from app.services.vision_service import VisionService
from app.services.watch_service import CameraFrame, WatchService
from app.utils.image_processing import ValidatedImage

logger = logging.getLogger(__name__)

CONFIRM_READINGS = 3  # a new status must be read this many times in a row
EMPTY_AT = 8  # percent; a few points above 0 because measuring isn't exact
HYSTERESIS = 8  # percent above a limit before a shelf counts as refilled
BLOCKED_OVERLAP = 0.03  # share of the shelf a person may cover
SAVE_STEP = 5  # percent; smaller level changes aren't written to the database
THUMB = (48, 48)
UNCHANGED = 1.0  # mean grey difference (0-255) below which a shelf looks the same


@dataclass
class Live:
    """In-memory state of one shelf."""

    state: ShelfState = "checking"
    readings: deque[int] = field(default_factory=lambda: deque(maxlen=CONFIRM_READINGS))
    thumb: np.ndarray | None = None  # the shelf when it last visibly changed
    fresh: int = 0  # readings since then
    reference: ShelfReference | None = None
    checked_at: datetime | None = None
    saved_level: int | None = None


def classify(level: int, low_at: int, previous: StockStatus | None) -> StockStatus:
    """Status for a level. Leaving low/empty needs a clear rise, so a level that
    hovers around a limit doesn't alert again and again."""
    empty_at = EMPTY_AT + (HYSTERESIS if previous == "empty" else 0)
    low_limit = low_at + (HYSTERESIS if previous in ("low", "empty") else 0)
    if level <= empty_at:
        return "empty"
    return "low" if level <= low_limit else "ok"


def covered(zone: BoundingBox, box: BoundingBox) -> float:
    """Share of the zone hidden by a box."""
    w = min(zone.x + zone.width, box.x + box.width) - max(zone.x, box.x)
    h = min(zone.y + zone.height, box.y + box.height) - max(zone.y, box.y)
    return max(0.0, w) * max(0.0, h) / (zone.width * zone.height)


class InventoryService:
    def __init__(
        self,
        settings: Settings,
        repos: Repositories,
        storage: StorageService,
        watch: WatchService,
        vision: VisionService,
        recognizer: ItemRecognizer | None,
    ) -> None:
        self.settings = settings
        self.repos = repos
        self.storage = storage
        self.watch = watch
        self.vision = vision
        self.recognizer = recognizer
        self._shelves: dict[str, list[Row]] = {}  # per user; the database is the source of truth
        self._live: dict[str, Live] = {}
        self._task: asyncio.Task | None = None

    # --- lifecycle --------------------------------------------------------
    def start(self) -> None:
        if self.recognizer is not None and self._task is None:
            self._task = asyncio.create_task(self._loop())

    async def close(self) -> None:
        if self._task:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
            self._task = None

    async def _loop(self) -> None:
        while True:
            await asyncio.sleep(self.settings.stock_check_seconds)
            try:
                await self.check()
            except Exception:
                logger.exception("Stock check failed")

    # --- shelves ----------------------------------------------------------
    def _list(self, user_id: str) -> list[Row]:
        if user_id not in self._shelves:
            self._shelves[user_id] = self.repos.inventory.list(user_id)
        return self._shelves[user_id]

    def _get(self, user_id: str, shelf_id: str) -> Row:
        row = next((r for r in self._list(user_id) if r["id"] == shelf_id), None)
        if row is None:
            raise NotFoundError("Shelf not found.")
        return row

    def _update(self, row: Row, values: Row) -> None:
        self.repos.inventory.update(row["user_id"], row["id"], values)
        row.update(values)

    def forget_user(self, user_id: str) -> None:
        self._shelves.pop(user_id, None)

    def overview(self, user_id: str) -> Inventory:
        online = {f.device_id: f for f in self.watch.newest_frames() if f.user_id == user_id}
        return Inventory(
            recognition=self.recognizer.status if self.recognizer else "disabled",
            shelves=[self._out(r, online.get(r["device_id"])) for r in self._list(user_id)],
        )

    def _out(self, row: Row, frame: CameraFrame | None) -> ShelfOut:
        live = self._live.get(row["id"], Live())
        state = live.state
        if not (row["full_path"] and row["empty_path"]):
            state = "setup"
        elif self.recognizer is None or self.recognizer.status == "error":
            state = "unavailable"
        elif frame is None:
            state = "offline"
        return ShelfOut(
            id=row["id"],
            product=row["product"],
            device_id=row["device_id"],
            camera_name=(frame.name if frame else None) or row["camera_name"],
            zone=BoundingBox(**row["zone"]),
            low_at=row["low_at"],
            has_full=bool(row["full_path"]),
            has_empty=bool(row["empty_path"]),
            state=state,
            status=row["status"],
            level=round(median(live.readings)) if live.readings else row["level"],
            checked_at=live.checked_at or row["checked_at"],
        )

    def get(self, user_id: str, shelf_id: str) -> ShelfOut:
        row = self._get(user_id, shelf_id)
        return self._out(row, self._frame(user_id, row["device_id"]))

    def create(self, user_id: str, body: ShelfCreate) -> ShelfOut:
        frame = self._frame(user_id, body.device_id)
        row = self.repos.inventory.create(
            {
                "id": str(uuid.uuid4()),
                "user_id": user_id,
                "device_id": body.device_id,
                "camera_name": frame.name if frame else None,
                "product": body.product,
                "zone": body.zone.model_dump(),
                "low_at": body.low_at,
                "full_path": None,
                "empty_path": None,
                "status": None,
                "level": None,
                "checked_at": None,
                "created_at": utc_now_iso(),
            }
        )
        self._shelves.pop(user_id, None)
        return self._out(row, frame)

    def edit(self, user_id: str, shelf_id: str, body: ShelfUpdate) -> ShelfOut:
        row = self._get(user_id, shelf_id)
        self._update(row, {"product": body.product, "low_at": body.low_at})
        if live := self._live.get(shelf_id):
            live.thumb = None  # judge again with the new limit
        return self.get(user_id, shelf_id)

    def delete(self, user_id: str, shelf_id: str) -> None:
        row = self._get(user_id, shelf_id)
        self.repos.inventory.delete(user_id, shelf_id)
        self._shelves.pop(user_id, None)
        self._live.pop(shelf_id, None)
        for path in (row["full_path"], row["empty_path"]):
            if path:
                self._remove_file(path)

    def _remove_file(self, path: str) -> None:
        try:
            self.storage.delete(path)
        except Exception:
            logger.warning("Could not delete shelf photo %s", path, exc_info=True)

    # --- reference photos ---------------------------------------------------
    async def take_photo(self, user_id: str, shelf_id: str, kind: PhotoKind) -> ShelfOut:
        """Save how the shelf looks right now as its full or empty reference."""
        row = await asyncio.to_thread(self._get, user_id, shelf_id)
        if self.recognizer is None:
            raise ConfigurationError("Inventory needs VISION_MODE=yolo_world and ITEM_RECOGNITION=true.")
        await asyncio.to_thread(self.recognizer.load)
        if self.recognizer.status != "ready":
            raise ConfigurationError("The recognition model could not be loaded; see the backend log.")
        frame = self._frame(user_id, row["device_id"])
        if frame is None:
            raise ConflictError("This camera is offline. Start it, then try again.")
        zone = BoundingBox(**row["zone"])
        if self._is_blocked(zone, await self._people(frame.image)):
            raise ConflictError("Someone is in front of the shelf. Try again when the view is clear.")
        await asyncio.to_thread(self._save_photo, row, kind, _cut(frame.image, zone))
        return await asyncio.to_thread(self.get, user_id, shelf_id)

    def _save_photo(self, row: Row, kind: PhotoKind, image: Image.Image) -> None:
        other = row["empty_path" if kind == "full" else "full_path"]
        if other:
            pair = {kind: image, ("empty" if kind == "full" else "full"): self._photo(other)}
            if not self._compare(pair["full"], pair["empty"]).usable:
                raise ConflictError("The full and empty photos look the same. Change the shelf, then try again.")
        out = io.BytesIO()
        image.save(out, format="JPEG", quality=92)
        path = f"{row['user_id']}/shelves/{uuid.uuid4()}.jpg"
        self.storage.upload(path, out.getvalue(), "image/jpeg")
        previous = row[f"{kind}_path"]
        # The old level was measured against the old photo.
        self._update(row, {f"{kind}_path": path, "status": None, "level": None, "checked_at": None})
        self._live.pop(row["id"], None)
        if previous:
            self._remove_file(previous)

    def photo(self, user_id: str, shelf_id: str, kind: PhotoKind) -> bytes:
        path = self._get(user_id, shelf_id)[f"{kind}_path"]
        if not path:
            raise NotFoundError("This photo hasn't been taken yet.")
        return self.storage.download(path)

    def _photo(self, path: str) -> Image.Image:
        with Image.open(io.BytesIO(self.storage.download(path))) as img:
            return img.convert("RGB")

    def _compare(self, full: Image.Image, empty: Image.Image) -> ShelfReference:
        grid = grid_for(*full.size)
        a, b = self.recognizer.patches([full, empty], grid)
        return ShelfReference(a, b, grid)

    # --- checking -----------------------------------------------------------
    def _frame(self, user_id: str, device_id: str) -> CameraFrame | None:
        return next(
            (f for f in self.watch.newest_frames() if (f.user_id, f.device_id) == (user_id, device_id)), None
        )

    async def _people(self, image: ValidatedImage) -> list[BoundingBox]:
        detections = await self.vision.detect_objects(image.data)
        return [p.bounding_box for p in self.vision.people(detections) if p.bounding_box]

    @staticmethod
    def _is_blocked(zone: BoundingBox, people: list[BoundingBox]) -> bool:
        return any(covered(zone, p) > BLOCKED_OVERLAP for p in people)

    async def check(self) -> None:
        """Look at every shelf once."""
        if self.recognizer is None or self.recognizer.status != "ready":
            return
        for frame in self.watch.newest_frames():
            shelves = [
                r
                for r in await asyncio.to_thread(self._list, frame.user_id)
                if r["device_id"] == frame.device_id and r["full_path"] and r["empty_path"]
            ]
            if shelves:
                try:
                    await self._check_camera(frame, shelves)
                except Exception:
                    logger.exception("Stock check failed for camera %s", frame.device_id)

    async def _check_camera(self, frame: CameraFrame, shelves: list[Row]) -> None:
        due = []
        for row in shelves:
            live = self._live.setdefault(row["id"], Live())
            image = await asyncio.to_thread(_cut, frame.image, BoundingBox(**row["zone"]))
            thumb = np.asarray(image.convert("L").resize(THUMB), dtype=np.float32)
            same = live.thumb is not None and float(np.abs(thumb - live.thumb).mean()) < UNCHANGED
            if not same:
                live.thumb, live.fresh = thumb, 0
            if live.state == "live" and live.fresh >= CONFIRM_READINGS:
                live.checked_at = frame.seen_at  # nothing changed since the last readings
            else:
                due.append((row, live, image))
        if not due:
            return
        people = await self._people(frame.image)
        for row, live, image in due:
            if self._is_blocked(BoundingBox(**row["zone"]), people):
                live.state = "blocked"
                continue
            photos = (row["full_path"], row["empty_path"])
            reading = await asyncio.to_thread(self._measure, row, live, image)
            if (row["full_path"], row["empty_path"]) != photos:
                continue  # a new reference photo was taken meanwhile
            if not reading.recognized:
                live.state = "view_changed"
                live.readings.clear()
                continue
            live.state, live.checked_at = "live", frame.seen_at
            live.fresh += 1
            live.readings.append(round(reading.level * 100))
            await asyncio.to_thread(self._judge, row, live)

    def _measure(self, row: Row, live: Live, image: Image.Image):
        if live.reference is None:
            live.reference = self._compare(self._photo(row["full_path"]), self._photo(row["empty_path"]))
        return live.reference.read(self.recognizer.patches([image], live.reference.grid)[0])

    def _judge(self, row: Row, live: Live) -> None:
        """Record a new status once enough readings agree."""
        if len(live.readings) < CONFIRM_READINGS:
            return
        level = round(median(live.readings))
        now = to_iso(live.checked_at)
        found = {classify(r, row["low_at"], row["status"]) for r in live.readings}
        if len(found) == 1 and (status := found.pop()) != row["status"]:
            first = row["status"] is None
            self._update(row, {"status": status, "level": level, "checked_at": now})
            live.saved_level = level
            if not (first and status == "ok"):  # a full shelf right after setup is no news
                self.repos.inventory.add_event(
                    {
                        "id": str(uuid.uuid4()),
                        "user_id": row["user_id"],
                        "shelf_id": row["id"],
                        "product": row["product"],
                        "camera_name": row["camera_name"],
                        "status": status,
                        "level": level,
                        "at": utc_now_iso(),
                    }
                )
            logger.info("Stock: %s is %s (%d%%)", row["product"], status, level)
        elif live.saved_level is None or abs(level - live.saved_level) >= SAVE_STEP:
            self._update(row, {"level": level, "checked_at": now})
            live.saved_level = level

    # --- history ------------------------------------------------------------
    def events(self, user_id: str, since: datetime | None, limit: int) -> StockEvents:
        rows = self.repos.inventory.events(user_id, to_iso(since) if since else None, limit)
        events = [StockEvent(**{k: r[k] for k in StockEvent.model_fields}) for r in rows]
        return StockEvents(events=events, cursor=events[0].at if events else since or datetime.now(UTC))


def _cut(image: ValidatedImage, zone: BoundingBox) -> Image.Image:
    with Image.open(io.BytesIO(image.data)) as src:
        return crop(src.convert("RGB"), zone, padding=0)
