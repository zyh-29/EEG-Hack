"""Continuous camera watching: store a memory only when something changes place.

Any camera (browser tab, phone, Raspberry Pi, IP camera bridge) POSTs a frame
about once a second. Per device:

  1. Motion gate (cheap, every frame): compare a 64x48 grayscale thumbnail with
     the previous frame. Nothing else runs while the scene is still.
  2. Settle: after motion, wait until the scene has been still for
     WATCH_SETTLE_SECONDS, so we analyze "the wallet on the shelf", not
     "a hand carrying the wallet".
  3. Detect (only on settled frames that differ from the last analyzed frame,
     plus a periodic heartbeat): run the vision service.
  4. Diff against the tracked scene: appeared / moved / disappeared.
     People are detected but never stored; while a person is in view, objects
     that vanish are treated as occluded rather than gone.
  5. Store: if anything changed, save the frame + one observation per
     appeared/moved object, then optionally ask Claude for better wording.

State is in memory per (user, device). After a restart the first analysis
becomes a fresh baseline snapshot.
"""

from __future__ import annotations

import asyncio
import io
import logging
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime

import numpy as np
from PIL import Image

from app.core.config import Settings
from app.repositories.base import Row
from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject
from app.schemas.watch import ChangeEvent, TrackedObjectOut, WatchFrameResponse, WatchPhase, WatchStatus
from app.services.enrichment_service import EnrichmentService
from app.services.memory_service import MemoryService
from app.services.vision_service import IGNORED_CLASSES, VisionService, annotate_locations
from app.utils.image_processing import ValidatedImage
from app.utils.spatial import center_distance, describe_position, iou

logger = logging.getLogger(__name__)

THUMB_SIZE = (64, 48)


@dataclass
class Tracked:
    name: str
    box: BoundingBox
    confidence: float
    location: str


@dataclass
class DeviceState:
    prev_thumb: np.ndarray | None = None
    analyzed_thumb: np.ndarray | None = None
    phase: WatchPhase = "baseline"
    last_motion_at: float = 0.0
    last_analysis_at: float | None = None
    scene: list[Tracked] = field(default_factory=list)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


@dataclass
class SceneDiff:
    scene: list[Tracked]
    changed: list[tuple[DetectedObject, ChangeEvent]]  # appeared / moved (stored as observations)
    disappeared: list[ChangeEvent]


def thumbnail(image: bytes) -> np.ndarray:
    with Image.open(io.BytesIO(image)) as img:
        small = img.convert("L").resize(THUMB_SIZE, Image.Resampling.BILINEAR)
    return np.asarray(small, dtype=np.float32)


def mean_diff(a: np.ndarray | None, b: np.ndarray | None) -> float:
    if a is None or b is None:
        return 0.0
    return float(np.abs(a - b).mean())


def diff_scene(
    scene: list[Tracked],
    detections: list[DetectedObject],
    *,
    report_confidence: float,
    move_threshold: float,
    person_present: bool,
) -> SceneDiff:
    """Match detections to tracked objects by name, then by nearest position."""
    remaining = list(scene)
    new_scene: list[Tracked] = []
    changed: list[tuple[DetectedObject, ChangeEvent]] = []

    for det in sorted(detections, key=lambda d: d.confidence, reverse=True):
        box = det.bounding_box
        if box is None:
            continue
        location = det.location or describe_position(box)
        candidates = [t for t in remaining if t.name == det.name]
        match = min(candidates, key=lambda t: center_distance(t.box, box), default=None)

        if match is None:
            if det.confidence < report_confidence:
                continue  # weak, untracked hit: ignore rather than flicker
            new_scene.append(Tracked(det.name, box, det.confidence, location))
            changed.append(
                (det, ChangeEvent(kind="appeared", object_name=det.name, location=location,
                                  confidence=det.confidence, bounding_box=box))
            )
            continue

        remaining.remove(match)
        moved = (
            center_distance(match.box, box) > move_threshold
            and iou(match.box, box) < 0.5
            and det.confidence >= report_confidence
        )
        new_scene.append(Tracked(det.name, box, max(det.confidence, match.confidence * 0.9), location))
        if moved:
            changed.append(
                (det, ChangeEvent(kind="moved", object_name=det.name, location=location,
                                  previous_location=match.location, confidence=det.confidence,
                                  bounding_box=box))
            )

    disappeared: list[ChangeEvent] = []
    for lost in remaining:
        if person_present:
            new_scene.append(lost)  # probably hidden behind someone; keep tracking
        else:
            disappeared.append(
                ChangeEvent(kind="disappeared", object_name=lost.name,
                            previous_location=lost.location, bounding_box=lost.box)
            )
    return SceneDiff(new_scene, changed, disappeared)


class WatchService:
    def __init__(
        self,
        settings: Settings,
        memory: MemoryService,
        vision: VisionService,
        enrichment: EnrichmentService,
    ) -> None:
        self.settings = settings
        self.memory = memory
        self.vision = vision
        self.enrichment = enrichment
        self._devices: dict[tuple[str, str], DeviceState] = {}

    def _state(self, user_id: str, device_id: str) -> DeviceState:
        return self._devices.setdefault((user_id, device_id), DeviceState())

    def reset(self, user_id: str, device_id: str) -> None:
        self._devices.pop((user_id, device_id), None)

    def status(self, user_id: str, device_id: str) -> WatchStatus:
        state = self._devices.get((user_id, device_id))
        if state is None:
            return WatchStatus(device_id=device_id, active=False)
        return WatchStatus(
            device_id=device_id,
            active=True,
            phase=state.phase,
            scene=_scene_out(state.scene),
            seconds_since_analysis=(
                round(time.monotonic() - state.last_analysis_at, 1)
                if state.last_analysis_at is not None
                else None
            ),
        )

    async def process(
        self, user_id: str, device_id: str, image: ValidatedImage, location_name: str | None
    ) -> WatchFrameResponse:
        state = self._state(user_id, device_id)
        if state.lock.locked():
            # Previous frame is still being analyzed; drop this one.
            return self._response(device_id, state, "busy", 0.0, message="Still analyzing previous frame")
        async with state.lock:
            return await self._process(user_id, device_id, state, image, location_name)

    async def _process(
        self,
        user_id: str,
        device_id: str,
        state: DeviceState,
        image: ValidatedImage,
        location_name: str | None,
    ) -> WatchFrameResponse:
        now = time.monotonic()
        thumb = await asyncio.to_thread(thumbnail, image.data)
        motion = mean_diff(thumb, state.prev_thumb)
        state.prev_thumb = thumb
        threshold = self.settings.watch_motion_threshold

        first = state.last_analysis_at is None
        if motion > threshold:
            state.phase = "motion"
            state.last_motion_at = now
            return self._response(device_id, state, "motion", motion)

        if not first and state.phase in ("motion", "settling"):
            if now - state.last_motion_at < self.settings.watch_settle_seconds:
                state.phase = "settling"
                return self._response(device_id, state, "settling", motion)
            if mean_diff(thumb, state.analyzed_thumb) <= threshold:
                # Something moved and came back (e.g. a hand passed through).
                state.phase = "idle"
                return self._response(device_id, state, "idle", motion, message="Scene unchanged after motion")
        elif not first:
            heartbeat_due = now - (state.last_analysis_at or 0) >= self.settings.watch_heartbeat_seconds
            if not heartbeat_due:
                state.phase = "idle"
                return self._response(device_id, state, "idle", motion)

        return await self._analyze(user_id, device_id, state, image, location_name, thumb, motion, first)

    async def _analyze(
        self,
        user_id: str,
        device_id: str,
        state: DeviceState,
        image: ValidatedImage,
        location_name: str | None,
        thumb: np.ndarray,
        motion: float,
        first: bool,
    ) -> WatchFrameResponse:
        try:
            detections = await self.vision.detect_objects(image.data)
        except Exception as exc:
            logger.exception("Detection failed for device %s", device_id)
            state.phase = "idle"
            return self._response(device_id, state, "idle", motion, message=f"Detection failed: {exc}")

        state.last_analysis_at = time.monotonic()
        state.analyzed_thumb = thumb
        state.phase = "idle"
        person_present = any(d.name in IGNORED_CLASSES for d in detections)
        objects = annotate_locations([d for d in detections if d.name not in IGNORED_CLASSES])

        diff = diff_scene(
            state.scene,
            objects,
            report_confidence=self.vision.report_confidence,
            move_threshold=self.settings.watch_move_threshold,
            person_present=person_present,
        )
        state.scene = diff.scene
        events = [e for _, e in diff.changed] + diff.disappeared
        phase: WatchPhase = "baseline" if first else "analyzed"

        if not events:
            return self._response(
                device_id, state, phase, motion, analyzed=True, person_present=person_present,
                message="No changes" if not first else "Baseline captured: no tracked objects in view",
            )

        frame, observation_rows = await self._store(
            user_id, device_id, image, location_name, diff, first
        )
        enrichment = "off"
        if self.enrichment.enabled and diff.changed:
            enrichment = "queued"
            self.enrichment.schedule(
                self._enrich(user_id, frame, image.data, diff.changed, observation_rows, location_name)
            )
        frame_out = await asyncio.to_thread(self.memory.get_memory, user_id, frame["id"])
        return self._response(
            device_id, state, phase, motion, analyzed=True, stored=True, events=events,
            frame=frame_out, person_present=person_present, enrichment=enrichment,
            message=f"Stored {len(events)} change(s)",
        )

    async def _store(
        self,
        user_id: str,
        device_id: str,
        image: ValidatedImage,
        location_name: str | None,
        diff: SceneDiff,
        first: bool,
    ) -> tuple[Row, list[Row]]:
        def location_text(event: ChangeEvent) -> str | None:
            parts = [p for p in (location_name, event.location) if p]
            return " · ".join(parts) or None

        detections = [
            det.model_copy(update={"location": location_text(event), "source": "vision"})
            for det, event in diff.changed
        ]
        metadata = {
            "trigger": "baseline" if first else "change",
            "device_id": device_id,
            "vision_mode": self.vision.name,
            "changes": [e.model_dump(mode="json") for _, e in diff.changed],
            "disappeared": [e.model_dump(mode="json") for e in diff.disappeared],
            "visible": sorted({t.name for t in diff.scene}),
        }

        frame = await asyncio.to_thread(
            self.memory.create_frame, user_id, image, datetime.now(UTC), location_name, metadata
        )
        try:
            rows = await asyncio.to_thread(self.memory.save_observations, user_id, frame, detections)
            await asyncio.to_thread(self.memory.mark_frame, user_id, frame["id"], "completed")
        except Exception:
            await asyncio.to_thread(self.memory.discard_frame, user_id, frame)
            raise
        return frame, rows

    async def _enrich(
        self,
        user_id: str,
        frame: Row,
        image: bytes,
        changed: list[tuple[DetectedObject, ChangeEvent]],
        observation_rows: list[Row],
        location_name: str | None,
    ) -> None:
        detections = [det for det, _ in changed]
        result = await self.enrichment.describe(image, detections, location_name)
        if result is None:
            return
        try:
            for placement in result.objects:
                i = placement.index - 1
                if not 0 <= i < len(observation_rows) or placement.location == "not clearly visible":
                    continue
                parts = [p for p in (location_name, placement.location) if p]
                await asyncio.to_thread(
                    self.memory.repos.observations.update_details,
                    user_id,
                    observation_rows[i]["id"],
                    " · ".join(parts),
                    placement.nearby_objects[:3],
                )
            metadata = {
                **(frame.get("metadata") or {}),
                "scene_description": result.scene_description,
                "enriched_by": self.enrichment.model,
            }
            await asyncio.to_thread(self.memory.repos.frames.update_metadata, user_id, frame["id"], metadata)
            logger.info("Enriched frame %s with %s", frame["id"], self.enrichment.model)
        except Exception:
            logger.exception("Failed to save enrichment for frame %s", frame["id"])

    def _response(
        self,
        device_id: str,
        state: DeviceState,
        phase: WatchPhase,
        motion: float,
        *,
        analyzed: bool = False,
        stored: bool = False,
        events: list[ChangeEvent] | None = None,
        frame: object = None,
        person_present: bool = False,
        enrichment: str = "off",
        message: str = "",
    ) -> WatchFrameResponse:
        return WatchFrameResponse(
            device_id=device_id,
            phase=phase,
            motion=round(motion, 2),
            analyzed=analyzed,
            stored=stored,
            person_present=person_present,
            changes=events or [],
            scene=_scene_out(state.scene),
            frame=frame,  # type: ignore[arg-type]
            vision_mode=self.vision.name,
            vision_status=self.vision.status,
            enrichment=enrichment,  # type: ignore[arg-type]
            message=message,
        )


def _scene_out(scene: list[Tracked]) -> list[TrackedObjectOut]:
    return [
        TrackedObjectOut(name=t.name, confidence=round(t.confidence, 3), location=t.location, bounding_box=t.box)
        for t in scene
    ]
