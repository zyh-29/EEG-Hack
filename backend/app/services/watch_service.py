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
     appeared/moved object, with location wording derived from the boxes.

State is in memory per (user, device). After a restart the first analysis
becomes a fresh baseline snapshot.
"""

from __future__ import annotations

import asyncio
import io
import logging
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING
from datetime import UTC, datetime

import numpy as np
from PIL import Image

from app.core.config import Settings
from app.core.errors import CameraConflictError, ConfigurationError
from app.repositories.base import Row
from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject
from app.services.item_recognizer import ItemRecognizer
from app.schemas.search import SightingCamera
from app.schemas.watch import (
    CameraList,
    CameraOut,
    ChangeEvent,
    FrameSource,
    SpatialObservation,
    TrackedObjectOut,
    WatchFrameResponse,
    WatchPhase,
    WatchStatus,
)
from app.services.memory_service import MemoryService

if TYPE_CHECKING:
    from app.services.billing_service import BillingService
from app.services.vision_service import IGNORED_CLASSES, VisionService, annotate_locations
from app.utils.image_processing import ValidatedImage, blur_regions, preview_jpeg
from app.utils.spatial import center_distance, containment, describe_position, iou

logger = logging.getLogger(__name__)

MAX_DEVICES = 100  # cameras kept in memory per user; the longest-silent one is dropped first
DETECTION_RETRY_SECONDS = 30.0
RELABEL_IOU = 0.6  # a differently-labeled box overlapping this much is the same object
LIVE_VIEWER_SECONDS = 5.0
STREAM_MAX_SECONDS = 600.0  # a live viewer counts as present this long after its last fetch
LIVE_MAX_WIDTH = 960  # after a detector error, wait before auto-retrying small changes
ONLINE_SECONDS = 15  # a camera that sent a frame this recently counts as online
THUMB_SIZE = (160, 120)  # enough resolution to notice an AirPods-sized change


@dataclass
class Tracked:
    name: str
    box: BoundingBox
    confidence: float
    location: str
    missed: int = 0  # consecutive analyses that didn't see it (disappearance pending)
    source: FrameSource | None = None


@dataclass
class DeviceState:
    latest_received: FrameSource | None = None
    latest_analyzed: FrameSource | None = None
    latest_stored: FrameSource | None = None
    spatial_observations: list[SpatialObservation] = field(default_factory=list)
    analysis_error: str | None = None
    session_id: str | None = None
    sequence: int | None = None
    retired_sessions: deque[str] = field(default_factory=lambda: deque(maxlen=32))
    prev_thumb: np.ndarray | None = None
    analyzed_thumb: np.ndarray | None = None
    phase: WatchPhase = "baseline"
    last_motion_at: float = 0.0
    last_analysis_at: float | None = None
    scene: list[Tracked] = field(default_factory=list)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    # Registry info for the Cameras page (wall-clock times).
    name: str | None = None
    location_name: str | None = None
    last_seen: datetime | None = None
    last_analysis: datetime | None = None
    last_change: datetime | None = None
    frames_received: int = 0
    changes_stored: int = 0
    person_present: bool = False
    preview: bytes | None = None
    # Live view: the newest frame (memory only, never stored) and its blurred JPEG.
    latest: ValidatedImage | None = None
    latest_seq: int = 0
    live_source: FrameSource | None = None
    rig_image: ValidatedImage | None = None
    live_jpeg: tuple[int, bytes] | None = None
    live_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    viewer_until: float = 0.0  # monotonic; someone watched the live view recently
    # Set (and replaced) whenever a new frame arrives; live streams wait on it.
    frame_event: asyncio.Event = field(default_factory=asyncio.Event)
    generation: int = 0  # bumped by reset(); an analysis started earlier is discarded
    retry_after: float = 0.0  # monotonic time; set after a detector failure


@dataclass(frozen=True)
class LiveImage:
    """Newest image of one online camera (for the 3D space)."""

    device_id: str
    name: str | None
    location_name: str | None
    seq: int
    image: ValidatedImage
    source: FrameSource | None = None


@dataclass(frozen=True)
class CameraFrame:
    """Newest frame of one online camera of any user (for background checks)."""

    user_id: str
    device_id: str
    name: str | None
    seen_at: datetime
    image: ValidatedImage


@dataclass
class SceneDiff:
    scene: list[Tracked]
    changed: list[tuple[DetectedObject, ChangeEvent]]  # appeared / moved (stored as observations)
    disappeared: list[ChangeEvent]


def thumbnail(image: bytes) -> np.ndarray:
    with Image.open(io.BytesIO(image)) as img:
        small = img.convert("L").resize(THUMB_SIZE, Image.Resampling.BILINEAR)
    return np.asarray(small, dtype=np.float32)


def frame_change(
    a: np.ndarray | None, b: np.ndarray | None, pixel_delta: float, tolerant: bool
) -> tuple[float, int]:
    """(mean abs difference, number of strongly changed pixels) between thumbnails.

    Global brightness is removed first, so auto-exposure isn't "change".
    The mean alone misses small objects (an AirPods case is ~0.1% of the frame);
    the changed-pixel count catches them. `tolerant` ignores shifts of up to one
    thumbnail pixel (camera wobble) at the cost of some sensitivity.
    """
    if a is None or b is None:
        return 0.0, 0
    a = a - a.mean()
    b = b - b.mean()
    if tolerant:
        h, w = a.shape
        padded = np.pad(b, 1, mode="edge")
        diff = np.min(
            [np.abs(a - padded[dy : dy + h, dx : dx + w]) for dy in range(3) for dx in range(3)],
            axis=0,
        )
    else:
        diff = np.abs(a - b)
    return float(np.abs(a - b).mean()), int((diff > pixel_delta).sum())


def diff_scene(
    scene: list[Tracked],
    detections: list[DetectedObject],
    *,
    min_confidence: Callable[[str], float],
    move_threshold: float,
    person_present: bool,
    confirm_misses: int = 1,
    source: FrameSource | None = None,
) -> SceneDiff:
    """Match detections to tracked objects by name, then by nearest position.

    Noise guards (both matter once alerts are on):
    * A detection with a different label on (nearly) the same box as a tracked
      object is the same object seen under another name ("phone" vs "remote
      control"): it is relabeled silently instead of "X disappeared, Y appeared".
    * A tracked object must be missed in `confirm_misses` consecutive analyses
      before it is reported as disappeared; until then it stays tracked.
    """
    remaining = list(scene)
    new_scene: list[Tracked] = []
    changed: list[tuple[DetectedObject, ChangeEvent]] = []
    ordered = [d for d in sorted(detections, key=lambda d: d.confidence, reverse=True) if d.bounding_box]

    # Pass 1: same name. Pass 2 (below): same place, different name.
    matches: dict[int, Tracked] = {}
    for det in ordered:
        candidates = [t for t in remaining if t.name == det.name]
        match = min(candidates, key=lambda t: center_distance(t.box, det.bounding_box), default=None)
        if match is not None:
            matches[id(det)] = match
            remaining.remove(match)
    relabeled: set[int] = set()
    for det in ordered:
        if id(det) in matches:
            continue
        overlap = max(remaining, key=lambda t: iou(t.box, det.bounding_box), default=None)
        if overlap is not None and iou(overlap.box, det.bounding_box) >= RELABEL_IOU:
            matches[id(det)] = overlap
            relabeled.add(id(det))
            remaining.remove(overlap)

    for det in ordered:
        box = det.bounding_box
        location = det.location or describe_position(box)
        match = matches.get(id(det))
        if id(det) in relabeled:
            # Same object, new label: follow the more confident name, no event.
            name = det.name if det.confidence >= match.confidence else match.name
            new_scene.append(Tracked(name, box, max(det.confidence, match.confidence * 0.9), location, source=source))
            continue

        if match is None:
            if det.confidence < min_confidence(det.name):
                continue  # weak, untracked hit: ignore rather than flicker
            new_scene.append(Tracked(det.name, box, det.confidence, location, source=source))
            changed.append(
                (det, ChangeEvent(kind="appeared", source=source, object_name=det.name, location=location,
                                  confidence=det.confidence, bounding_box=box))
            )
            continue

        moved = (
            center_distance(match.box, box) > move_threshold
            and iou(match.box, box) < 0.5
            and det.confidence >= min_confidence(det.name)
        )
        new_scene.append(Tracked(det.name, box, max(det.confidence, match.confidence * 0.9), location, source=source))
        if moved:
            changed.append(
                (det, ChangeEvent(kind="moved", source=source, object_name=det.name, location=location,
                                  previous_location=match.location, confidence=det.confidence,
                                  bounding_box=box))
            )

    disappeared: list[ChangeEvent] = []
    for lost in remaining:
        if person_present:
            new_scene.append(lost)  # probably hidden behind someone; keep tracking
        elif lost.missed + 1 < confirm_misses:
            # Not seen this time: keep it and look again before calling it gone.
            new_scene.append(replace(lost, missed=lost.missed + 1))
        else:
            disappeared.append(
                ChangeEvent(kind="disappeared", source=lost.source, object_name=lost.name,
                            previous_location=lost.location, bounding_box=lost.box)
            )
    return SceneDiff(new_scene, changed, disappeared)


class WatchService:
    def __init__(
        self,
        settings: Settings,
        memory: MemoryService,
        vision: VisionService,
    ) -> None:
        self.settings = settings
        self.memory = memory
        self.vision = vision
        self.recognizer: ItemRecognizer | None = None  # set by the container when available
        # Membership limits (set by the container): which objects to track, My items.
        self.billing: BillingService | None = None
        self._devices: dict[tuple[str, str], DeviceState] = {}

    def _state(self, user_id: str, device_id: str) -> DeviceState:
        key = (user_id, device_id)
        if key not in self._devices:
            # Bound memory per user: drop this user's longest-silent camera
            # (never another user's, never one that is mid-analysis).
            mine = [k for k in self._devices if k[0] == user_id]
            if len(mine) >= MAX_DEVICES:
                idle = [k for k in mine if not self._devices[k].lock.locked()]
                if not idle:
                    raise ConfigurationError("Camera registry is busy. Retry shortly.")
                oldest = min(idle, key=lambda k: self._devices[k].last_seen or datetime.min.replace(tzinfo=UTC))
                del self._devices[oldest]
        return self._devices.setdefault(key, DeviceState())

    def reset(self, user_id: str, device_id: str) -> None:
        """Forget the tracked scene (next frame = new baseline); keep the camera listed."""
        state = self._devices.get((user_id, device_id))
        if state is None:
            return
        # Reset in place (same object, same lock) so an analysis that is still
        # running can't race a second one; it sees the new generation and drops
        # its result.
        state.generation += 1
        state.prev_thumb = None
        state.analyzed_thumb = None
        state.phase = "baseline"
        state.last_motion_at = 0.0
        state.last_analysis_at = None
        state.last_analysis = None
        state.latest_analyzed = None
        state.spatial_observations = []
        state.analysis_error = None
        state.scene = []
        state.person_present = False
        state.preview = None
        state.retry_after = 0.0

    def active_devices(self, user_id: str, within_seconds: float = 60.0) -> set[str]:
        """Cameras of this user that sent a frame recently (for plan camera limits)."""
        now = datetime.now(UTC)
        return {
            d
            for (u, d), st in self._devices.items()
            if u == user_id and st.last_seen and (now - st.last_seen).total_seconds() <= within_seconds
        }

    def forget(self, user_id: str, device_id: str) -> None:
        """Remove a camera from the list (its stored memories stay)."""
        self._devices.pop((user_id, device_id), None)

    async def forget_user(self, user_id: str) -> None:
        """Drop every camera of a user, after any analysis still running has ended."""
        for key in [k for k in self._devices if k[0] == user_id]:
            self.reset(*key)  # a running analysis drops its result
            async with self._devices[key].lock:
                pass
            self.forget(*key)

    def cameras(self, user_id: str) -> CameraList:
        now = datetime.now(UTC)
        out = [
            CameraOut(
                device_id=device_id,
                **_frame_state(st),
                analysis_busy=st.lock.locked(),
                analysis_stale=bool(
                    st.latest_analyzed is None or st.analysis_error or st.latest_received is None
                    or st.last_seen is None or (now - st.last_seen).total_seconds() > ONLINE_SECONDS
                    or (now - st.latest_received.received_at).total_seconds() > ONLINE_SECONDS
                    or (now - st.latest_analyzed.received_at).total_seconds()
                    > self.settings.watch_heartbeat_seconds + ONLINE_SECONDS
                ),
                name=st.name,
                location_name=st.location_name,
                online=bool(st.last_seen and (now - st.last_seen).total_seconds() <= ONLINE_SECONDS),
                phase=st.phase if st.last_seen else None,
                last_seen=st.last_seen,
                last_analysis=st.last_analysis,
                last_change=st.last_change,
                frames_received=st.frames_received,
                changes_stored=st.changes_stored,
                person_present=st.person_present,
                scene=_scene_out(st.scene),
                has_preview=st.preview is not None,
            )
            for (uid, device_id), st in self._devices.items()
            if uid == user_id
        ]
        out.sort(key=lambda c: (not c.online, (c.name or c.device_id).lower()))
        return CameraList(cameras=out, online_seconds=ONLINE_SECONDS)

    @staticmethod
    def _publish(state: DeviceState, image: ValidatedImage) -> None:
        """Make `image` the camera's newest frame and wake any live streams."""
        state.latest = image
        state.latest_seq += 1
        event, state.frame_event = state.frame_event, asyncio.Event()
        event.set()

    def live_state(self, user_id: str, device_id: str) -> DeviceState | None:
        return self._devices.get((user_id, device_id))

    def live_frame(self, user_id: str, device_id: str, image: ValidatedImage) -> bool:
        """A frame for the live view only (sent ~10/s while someone watches):
        no motion check, no detection, nothing stored. Returns whether anyone
        is still watching, so the camera knows when to stop sending them.
        Only cameras already running Watch mode are accepted."""
        state = self._devices.get((user_id, device_id))
        if state is None:
            return False
        state.last_seen = datetime.now(UTC)
        # A live JPEG has its own receive time and dimensions. Never borrow
        # an analysis frame's timestamp, orientation or sequence.
        previous = state.latest_received
        state.live_source = FrameSource(
            device_id=device_id, received_at=state.last_seen,
            frame_width=image.width, frame_height=image.height,
            camera_role=previous.camera_role if previous else None,
            environment_id=previous.environment_id if previous else None,
        )
        self._publish(state, image)
        return time.monotonic() < state.viewer_until

    def live_images(self, user_id: str) -> list[LiveImage]:
        """Newest image of every online camera. Counts as watching live, so the
        cameras send frames faster (and show "Viewed live") while this is called."""
        now = datetime.now(UTC)
        out = []
        for (uid, device_id), st in self._devices.items():
            if uid != user_id or st.latest is None or st.last_seen is None:
                continue
            if (now - st.last_seen).total_seconds() > LIVE_VIEWER_SECONDS:
                continue
            st.viewer_until = time.monotonic() + LIVE_VIEWER_SECONDS
            out.append(LiveImage(device_id, st.name, st.location_name, st.latest_seq, st.latest, st.live_source))
        return out

    def rig_images(self, user_id: str, environment: str) -> list[LiveImage]:
        """Only full-resolution analysis frames. Live JPEGs never carry calibration."""
        now = datetime.now(UTC)
        out = []
        for (uid, device), st in self._devices.items():
            src = st.latest_received
            if (uid == user_id and src and src.environment_id == environment and src.camera_role
                    and st.rig_image and (now - src.received_at).total_seconds() <= LIVE_VIEWER_SECONDS):
                out.append(LiveImage(device, st.name, st.location_name, st.frames_received, st.rig_image, src))
        return sorted(out, key=lambda c: c.source.camera_role)

    def newest_frames(self) -> list[CameraFrame]:
        """Newest frame of every online camera, without counting as a live viewer."""
        now = datetime.now(UTC)
        return [
            CameraFrame(user_id, device_id, st.name, st.last_seen, st.latest)
            for (user_id, device_id), st in self._devices.items()
            if st.latest is not None and st.last_seen and (now - st.last_seen).total_seconds() <= ONLINE_SECONDS
        ]

    async def stream(self, user_id: str, device_id: str):
        """Yield each new live-view JPEG as it arrives (for an MJPEG stream).
        Ends when the camera goes away or after STREAM_MAX_SECONDS (the viewer
        reconnects); the HTTP layer stops it when the viewer disconnects."""
        last_seq = -1
        deadline = time.monotonic() + STREAM_MAX_SECONDS
        while time.monotonic() < deadline:
            state = self._devices.get((user_id, device_id))
            if state is None:
                return
            state.viewer_until = time.monotonic() + LIVE_VIEWER_SECONDS
            if state.latest is not None and state.latest_seq != last_seq:
                last_seq = state.latest_seq
                data = await self.live(user_id, device_id)
                if data:
                    yield data
                continue
            try:
                await asyncio.wait_for(state.frame_event.wait(), timeout=2.0)
            except TimeoutError:
                pass  # no frame for a while; loop to refresh viewer_until

    async def live(self, user_id: str, device_id: str) -> bytes | None:
        """Newest frame as a JPEG for the live view, people blurred.

        Memory only, never stored. Person detection runs here, so it costs
        nothing unless someone is watching. If blurring is on and detection
        fails, nothing is returned rather than an unblurred frame."""
        state = self._devices.get((user_id, device_id))
        if state is None or state.latest is None:
            return None
        state.viewer_until = time.monotonic() + LIVE_VIEWER_SECONDS
        async with state.live_lock:
            seq, image = state.latest_seq, state.latest
            if state.live_jpeg and state.live_jpeg[0] == seq:
                return state.live_jpeg[1]
            if (
                not self.settings.privacy_blur_people
                and image.format == "JPEG"
                and image.width <= LIVE_MAX_WIDTH
            ):
                # Nothing to blur and already small: forward the camera's JPEG as is.
                state.live_jpeg = (seq, image.data)
                return image.data
            people: list = []
            keep: list = []
            if self.settings.privacy_blur_people:
                try:
                    detections = await self.vision.detect_objects(image.data)
                except Exception:
                    logger.warning("Live view: person detection failed for %s", device_id, exc_info=True)
                    return None
                people = self.vision.blur_boxes(detections)
                keep = self.vision.sharp_boxes([d for d in detections if d.name != "person"])
            data = await asyncio.to_thread(preview_jpeg, image, people, LIVE_MAX_WIDTH, keep)
            state.live_jpeg = (seq, data)
            return data

    def sighting(self, user_id: str, device_id: str, item: str, seen_at: datetime) -> SightingCamera | None:
        """What `device_id` knows about `item` right now (for search answers).

        Only reports what the tracker actually holds; never guesses."""
        state = self._devices.get((user_id, device_id))
        if state is None:
            return None
        now = datetime.now(UTC)
        if seen_at.tzinfo is None:
            seen_at = seen_at.replace(tzinfo=UTC)
        online = bool(state.last_seen and (now - state.last_seen).total_seconds() <= ONLINE_SECONDS)
        still: bool | None = None
        if online and state.last_analysis is not None:
            if any(t.name == item for t in state.scene):
                still = True
            elif state.last_analysis > seen_at and not state.person_present:
                # Looked again after the sighting, with nobody blocking the view.
                still = False
        return SightingCamera(
            device_id=device_id,
            name=state.name,
            location_name=state.location_name,
            online=online,
            still_in_view=still,
        )

    def preview(self, user_id: str, device_id: str) -> bytes | None:
        state = self._devices.get((user_id, device_id))
        return state.preview if state else None

    def status(self, user_id: str, device_id: str) -> WatchStatus:
        state = self._devices.get((user_id, device_id))
        if state is None:
            return WatchStatus(device_id=device_id, active=False)
        return WatchStatus(
            device_id=device_id,
            active=True,
            **_frame_state(state),
            phase=state.phase,
            scene=_scene_out(state.scene),
            seconds_since_analysis=(
                round(time.monotonic() - state.last_analysis_at, 1)
                if state.last_analysis_at is not None
                else None
            ),
        )

    async def process(
        self,
        user_id: str,
        device_id: str,
        image: ValidatedImage,
        location_name: str | None,
        camera_name: str | None = None,
        *,
        source: FrameSource | None = None,
    ) -> WatchFrameResponse:
        source = source or FrameSource(device_id=device_id, received_at=datetime.now(UTC),
                                       frame_width=image.width, frame_height=image.height)
        # All admission checks and the reservation run on one event loop before any await.
        if source.camera_role:
            for (owner, other_id), other in self._devices.items():
                previous = other.latest_received
                if (owner == user_id and other_id != device_id and previous
                        and previous.environment_id == source.environment_id
                        and previous.camera_role == source.camera_role):
                    raise CameraConflictError(f"{source.camera_role} in {source.environment_id} belongs to {other_id}")
        state = self._state(user_id, device_id)
        if state.latest_received and source.received_at < state.latest_received.received_at:
            raise CameraConflictError("A newer frame was already admitted during validation")
        session, sequence = source.capture_session_id, source.frame_sequence
        if session:
            if session in state.retired_sessions:
                raise CameraConflictError("Capture session has ended")
            if session == state.session_id and sequence is not None and state.sequence is not None:
                if sequence <= state.sequence:
                    raise CameraConflictError("Duplicate or out-of-order frame sequence")
            if session != state.session_id:
                if state.session_id:
                    state.retired_sessions.append(state.session_id)
                state.session_id, state.sequence = session, None
            if sequence is not None:
                state.sequence = sequence
        state.rig_image = image if source.rig_config else None
        state.latest_received = state.live_source = source
        state.last_seen = datetime.now(UTC)
        state.frames_received += 1
        self._publish(state, image)
        state.location_name = location_name or state.location_name
        state.name = camera_name or state.name
        if state.lock.locked():
            # Previous frame is still being analyzed; drop this one.
            return self._response(device_id, state, "busy", 0.0, message="Still analyzing previous frame")
        async with state.lock:
            return await self._process(user_id, device_id, state, image, location_name, source)

    async def _process(
        self,
        user_id: str,
        device_id: str,
        state: DeviceState,
        image: ValidatedImage,
        location_name: str | None,
        source: FrameSource,
    ) -> WatchFrameResponse:
        now = time.monotonic()
        cfg = self.settings
        generation = state.generation
        thumb = await asyncio.to_thread(thumbnail, image.data)
        if generation != state.generation:
            return self._response(device_id, state, "baseline", 0.0, message="Reset during capture")
        motion, moving_px = frame_change(thumb, state.prev_thumb, cfg.watch_pixel_delta, tolerant=True)
        state.prev_thumb = thumb

        first = state.last_analysis_at is None
        if motion > cfg.watch_motion_threshold or moving_px >= cfg.watch_motion_pixels:
            state.phase = "motion"
            state.last_motion_at = now
            return self._response(device_id, state, "motion", motion)

        if not first and state.phase in ("motion", "settling"):
            if now - state.last_motion_at < cfg.watch_settle_seconds:
                state.phase = "settling"
                return self._response(device_id, state, "settling", motion)
            if not self._changed_since_analysis(state, thumb):
                # Something moved and came back (e.g. a hand passed through).
                state.phase = "idle"
                return self._response(device_id, state, "idle", motion, message="Scene unchanged after motion")
        elif not first:
            if now >= state.retry_after and self._changed_since_analysis(state, thumb):
                # A small change with no visible motion (an item set down between
                # frames): wait for the settle period, then analyze.
                state.phase = "settling"
                state.last_motion_at = now
                return self._response(device_id, state, "settling", motion, message="Small change detected")
            heartbeat_due = now - (state.last_analysis_at or 0) >= cfg.watch_heartbeat_seconds
            # An item went missing in the last analysis: look again (after the
            # settle time) to confirm before reporting it gone.
            confirm_due = any(t.missed for t in state.scene) and (
                now - (state.last_analysis_at or 0) >= cfg.watch_settle_seconds
            )
            if not heartbeat_due and not confirm_due:
                state.phase = "idle"
                return self._response(device_id, state, "idle", motion)

        if now < state.retry_after:
            return self._response(device_id, state, "idle", motion, message="Waiting to retry detection")
        return await self._analyze(user_id, device_id, state, image, location_name, thumb, motion, first, source)

    def _changed_since_analysis(self, state: DeviceState, thumb: np.ndarray) -> bool:
        cfg = self.settings
        mean, changed_px = frame_change(thumb, state.analyzed_thumb, cfg.watch_pixel_delta, tolerant=False)
        return mean > cfg.watch_motion_threshold or changed_px >= cfg.watch_change_pixels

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
        source: FrameSource,
    ) -> WatchFrameResponse:
        generation = state.generation
        try:
            detections = await self.vision.detect_objects(image.data)
            if self.recognizer is not None and (self.billing is None or self.billing.has(user_id, "my_items")):
                detections = await self.recognizer.refine(user_id, image.data, detections)
        except Exception as exc:
            if state.generation != generation:
                return self._response(device_id, state, "baseline", motion, message="Reset during analysis")
            logger.exception("Detection failed for device %s", device_id)
            state.phase = "idle"
            # Don't re-trigger the (expensive) detector every settle period.
            state.analysis_error = f"Detection failed: {exc}"
            state.retry_after = time.monotonic() + DETECTION_RETRY_SECONDS
            return self._response(device_id, state, "idle", motion, message=f"Detection failed: {exc}")
        if state.generation != generation:
            # The scene was reset while we were analyzing; this result is stale.
            return self._response(device_id, state, "baseline", motion, message="Reset during analysis")

        people = self.vision.people(detections)
        person_present = bool(people)
        blur_boxes = self.vision.blur_boxes(detections)
        try:
            preview = await asyncio.to_thread(
                preview_jpeg,
                image,
                blur_boxes if self.settings.privacy_blur_people else [],
            )
        except Exception:
            preview = None
            logger.warning("Could not build preview for device %s", device_id, exc_info=True)
        person_boxes = [p.bounding_box for p in people if p.bounding_box]
        held_min = self.settings.watch_held_min_confidence
        objects = annotate_locations(
            [
                d
                for d in detections
                if d.name not in IGNORED_CLASSES
                and not (
                    d.confidence < held_min
                    and d.bounding_box
                    and any(containment(d.bounding_box, p) >= 0.85 for p in person_boxes)
                )
            ]
        )

        if self.billing is not None:
            keep = await asyncio.to_thread(self.billing.filter_objects, user_id, [o.name for o in objects])
            objects = [o for o in objects if o.name in keep]

        diff = diff_scene(
            state.scene,
            objects,
            min_confidence=self.vision.min_confidence,
            move_threshold=self.settings.watch_move_threshold,
            person_present=person_present,
            confirm_misses=self.settings.watch_confirm_misses,
            source=source,
        )
        if state.generation != generation:
            return self._response(device_id, state, "baseline", motion, message="Reset during preview")
        # Commit the snapshot together. Trackers can retain occluded objects; fusion
        # receives only boxes actually measured by the detector on this image.
        state.spatial_observations = [
            SpatialObservation(source=source, label=obj.name, confidence=obj.confidence,
                               bounding_box=obj.bounding_box)
            for obj in objects if obj.bounding_box is not None
        ]
        state.latest_analyzed = source
        state.last_analysis_at = time.monotonic()
        state.last_analysis = datetime.now(UTC)
        state.analysis_error = None
        state.analyzed_thumb = thumb
        state.phase = "idle"
        state.preview = preview
        state.person_present = person_present
        state.scene = diff.scene
        events = [e for _, e in diff.changed] + diff.disappeared
        phase: WatchPhase = "baseline" if first else "analyzed"

        if not events:
            return self._response(
                device_id, state, phase, motion, analyzed=True, person_present=person_present,
                message=self._quiet_message(user_id, first),
            )

        blurred = 0
        if self.settings.privacy_blur_people and blur_boxes:
            image = await asyncio.to_thread(
                blur_regions,
                image,
                blur_boxes,
                keep=self.vision.sharp_boxes(objects),
            )
            blurred = len(blur_boxes)
        if state.generation != generation:
            return self._response(device_id, state, "baseline", motion, message="Reset before storage")
        frame = await self._store(
            user_id, device_id, image, location_name, diff, first, source, blurred, camera_name=state.name
        )
        state.latest_stored = source
        state.changes_stored += len(events)
        state.last_change = datetime.now(UTC)
        frame_out = await asyncio.to_thread(self.memory.get_memory, user_id, frame["id"])
        return self._response(
            device_id, state, phase, motion, analyzed=True, stored=True, events=events,
            frame=frame_out, person_present=person_present,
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
        source: FrameSource,
        people_blurred: int = 0,
        camera_name: str | None = None,
    ) -> Row:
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
            "camera_name": camera_name,
            "frame_source": source.model_dump(mode="json"),
            "vision_mode": self.vision.name,
            "changes": [e.model_dump(mode="json") for _, e in diff.changed],
            "disappeared": [e.model_dump(mode="json") for e in diff.disappeared],
            "visible": sorted({t.name for t in diff.scene}),
            "people_blurred": people_blurred,
        }

        frame = await asyncio.to_thread(
            self.memory.create_frame, user_id, image, source.captured_at or source.received_at, location_name, metadata
        )
        try:
            await asyncio.to_thread(self.memory.save_observations, user_id, frame, detections)
            await asyncio.to_thread(self.memory.mark_frame, user_id, frame["id"], "completed")
        except Exception:
            await asyncio.to_thread(self.memory.discard_frame, user_id, frame)
            raise
        return frame

    def _quiet_message(self, user_id: str, first: bool) -> str:
        if self.billing is not None and self.billing.tracked_names(user_id) == set():
            return "No objects picked to watch yet. Choose up to your plan's limit on the Plan page."
        return "No changes" if not first else "Baseline captured: no tracked objects in view"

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
        message: str = "",
    ) -> WatchFrameResponse:
        return WatchFrameResponse(
            **_frame_state(state),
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
            message=message,
            live_viewer=time.monotonic() < state.viewer_until,
        )


def _frame_state(state: DeviceState) -> dict:
    return dict(latest_received=state.latest_received, latest_analyzed=state.latest_analyzed,
                latest_stored=state.latest_stored, spatial_observations=state.spatial_observations,
                analysis_error=state.analysis_error)


def _scene_out(scene: list[Tracked]) -> list[TrackedObjectOut]:
    return [
        TrackedObjectOut(name=t.name, confidence=round(t.confidence, 3), location=t.location, bounding_box=t.box, source=t.source)
        for t in scene
    ]
