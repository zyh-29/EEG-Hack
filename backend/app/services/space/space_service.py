"""The live 3D space: cameras in, one shared model of the surroundings out.

Runs only while someone has the Space page open (the page polls `state`, which
keeps the loop alive); otherwise it costs nothing. Space stores numerical calibration and opt-in background references.
Raw Space recording needs explicit local development opt-in.

Each round:
  1. newest image from every online camera
  2. detector: people, furniture, items (plus the user's own items)
  3. geometry network: depth + pose per camera, aligned to the keyframe map
  4. detections lifted to 3D, merged across cameras, tracked over time
People are left out of the mapped surfaces and appear only as plain figures.
"""

from __future__ import annotations

import asyncio
import io
import logging
import struct
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime

import numpy as np
from PIL import Image

from app.core.config import Settings
from app.schemas.inventory import ShelfOut
from app.schemas.space import (
    CameraHeight,
    SpaceCamera,
    SpaceCoverage,
    SpaceLayout,
    SpaceObject,
    SpaceShelf,
    SpaceState,
    SpaceTable,
    SpaceWall,
)
from app.schemas.vision import DetectedObject
from app.services.item_recognizer import ItemRecognizer
from app.services.space import coverage
from app.services.space.geometry import (
    KNOWN_SIZES,
    Similarity,
    estimate_up,
    floor_height,
    floor_level,
    scale_from_sizes,
    upright_rotation,
)
from app.services.space.geometry_model import GeometryModel, View
from app.services.space.handheld_frame import (
    TYPICAL_CAMERA_HEIGHT, SteadyUp, better, scale_from_height, steady_scale, unplaced_hint,
)
from app.services.space.look import FRONT_PAINTED, TOP_PAINTED, encode, hex_color, main_color, paint_front, paint_top, surface_color
from app.services.space.layout import (
    GUESSED_TABLE_HEIGHTS, GUESSED_WALL_TOPS, MIN_WALL_TOP, TABLE_HEIGHTS, Layout, Slab, arrange,
)
from app.services.space.mapper import MAX_ALIGN_ERROR, CameraImage, SpaceMap, Surface
from app.services.space.objects import (
    FURNITURE,
    Sighting,
    Tracker,
    clean_detections,
    face_tables,
    fully_in_frame,
    lift,
    longest_side,
    merge_sightings,
    refine_centers,
)
from app.services.space.outlines import Outliner
from app.services.space.shelves import TRUSTED_STATES, panel
from app.services.space.support import FloorMemory
from app.services.vision_service import VisionService
from app.utils.spatial import containment, iou
from app.schemas.observations import BoundingBox
from app.services.watch_service import LIVE_VIEWER_SECONDS, LiveImage, WatchService
from app.services.space.recording import Recorder
from app.services.space.benchmark import Experiment, measure


logger = logging.getLogger(__name__)

VIEWER_SECONDS = 6.0  # keep updating this long after the page's last request
MAX_CAMERAS = 5  # solved together per round
MAP_SECONDS = 3.0  # rebuild the surface map at most this often
ROUND_SECONDS = 0.15  # shortest round, so the GPU also serves Watch mode
OUTLINE_SECONDS = 2.5  # while a phone walks, outlines wait: losing its place is worse than a late color
DETECT_SECONDS = 0.6  # objects are looked for at most this often; the map follows every frame
PEOPLE_SECONDS = 1.5  # person boxes from a detection this old still mask the map
KEEP_POSES = 24  # where the cameras were for recent frames, for detections that finish later
RESTART_SECONDS = 4.0  # no camera recognizes a barely started map for this long: start over
KEEP_SECONDS = 600.0  # a scanned room is kept much longer (the Rebuild button drops it at once)
ORPHAN_SECONDS = 12.0  # ...unless no camera that is still sending was ever placed on it
KEEP_KEYFRAMES = 5
MAX_SESSIONS = 4
PEOPLE_MASK_CONFIDENCE = 0.12  # hide anything that might be a person from the map
BLINK_SECONDS = 1.2  # the detector misses things for a moment; still "in view" until then
ASSUMED_DEPTH = 1.6  # meters to the middle of the scene when nothing gives the scale
SCALE_VOTES = 160
TABLE_HEIGHT = 0.74  # used when a table is the lowest thing any camera sees

# Room-sized things the Watch detector doesn't track but a 3D model needs.
SCENE_CLASSES = (
    "chair=chair|office chair,couch=couch|sofa,table=table|desk,bed,monitor=computer monitor|tv screen,"
    "keyboard=computer keyboard,cabinet=cabinet|drawer,bookshelf,potted plant,trash can,"
    "soda can=soda can|drink can,box=cardboard box,lamp,teddy bear"
)
SCENE_CONFIDENCE = 0.35
CLOSEUP_SHARE = 0.6  # of the picture's long side: two overlapping windows cover it
UNOUTLINED = {"person", "table"}  # people stay plain figures; tables come from the scan


@dataclass
class Session:
    map: SpaceMap
    tracker: Tracker = field(default_factory=Tracker)
    layout: Layout = field(default_factory=Layout)
    frame: Similarity | None = None  # map -> space
    origin: np.ndarray | None = None  # map point that stays at x = z = 0
    forward: np.ndarray | None = None  # map direction that stays at -z
    votes: deque = field(default_factory=lambda: deque(maxlen=SCALE_VOTES))
    scale_references: int = 0
    scale_kind: str | None = None  # where the handheld scale comes from: assumed, objects or measured
    up: SteadyUp = field(default_factory=SteadyUp)
    camera_heights: dict[str, float] = field(default_factory=dict)  # device -> meters above the floor, measured
    table_tops: deque = field(default_factory=lambda: deque(maxlen=12))
    floor: FloorMemory = field(default_factory=FloorMemory)
    above_floor: float = 0.0  # height of the lowest visible surface over the real floor
    viewer_until: float = 0.0
    task: asyncio.Task | None = None
    last_seq: dict[str, int] = field(default_factory=dict)
    last_placed_at: float = 0.0
    mapped_by: set[str] = field(default_factory=set)  # cameras placed on this map at some point
    detecting: asyncio.Task | None = None  # objects being looked for, in frames already mapped
    detected_at: float = -1e9
    closeups: dict[str, int] = field(default_factory=dict)  # device -> half of the picture looked at up close last
    poses: dict = field(default_factory=dict)  # (device, seq) -> placement of that frame
    people: dict = field(default_factory=dict)  # device -> (time, person boxes)
    shelves: list[ShelfOut] = field(default_factory=list)
    panels: dict[str, np.ndarray] = field(default_factory=dict)  # shelf id -> corners, map frame
    last_map_at: float = 0.0
    map_dirty: bool = False
    map_version: int = 0
    map_bytes: bytes = b""
    outlined: dict[str, float] = field(default_factory=dict)  # device -> when last
    scan: Surface | None = None  # the published surface, for the colors of tables and floor
    tints: dict = field(default_factory=dict)  # color of parts of that surface
    coverage: SpaceCoverage | None = None  # recomputed with the map, not per request
    cameras: list[SpaceCamera] = field(default_factory=list)
    tracks: list = field(default_factory=list)
    status: str = "loading"
    message: str = "Starting"
    update_ms: float | None = None
    error_count: int = 0
    map_ms: float | None = None
    scale_objects: list[str] = field(default_factory=list)
    triangles: dict[str, int] = field(default_factory=dict)
    recorder: Recorder | None = None
    environment: str | None = None
    sync_mode: str = "best"
    experiment: Experiment | None = None
    timing: dict = field(default_factory=dict)
    published_timing: dict = field(default_factory=dict)
    solves: deque = field(default_factory=lambda: deque(maxlen=120))
    last_good: float | None = None
    verified_key: tuple | None = None
    last_group_at: float | None = None
    calibration_lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class SpaceService:
    def __init__(
        self,
        settings: Settings,
        watch: WatchService,
        vision: VisionService | None,
        model: GeometryModel | None,
        recognizer: ItemRecognizer | None = None,
        outliner: Outliner | None = None,
        reference_repo=None,
    ) -> None:
        self.settings = settings
        self.watch = watch
        self.vision = vision
        self.model = model
        self.recognizer = recognizer
        self.outliner = outliner
        self.reference_repo = reference_repo
        self.list_shelves: Callable[[str], list[ShelfOut]] | None = None  # from Inventory
        self._sessions: dict[str, Session] = {}
        self._record = (settings.space_record_rounds if settings and settings.app_env == "development"
                        and settings.storage_mode == "local" else 0)

    @property
    def enabled(self) -> bool:
        return self.vision is not None and self.model is not None

    # --- API ------------------------------------------------------------------------
    def state(self, user_id: str) -> SpaceState:
        """Current model; calling it keeps the model updating."""
        if not self.enabled:
            return SpaceState(
                status="off", message="The 3D view needs the real detector: set VISION_MODE=yolo_world and SPACE_3D=true."
            )
        s = self._session(user_id)
        s.viewer_until = time.monotonic() + VIEWER_SECONDS
        if s.task is None or s.task.done():
            s.task = asyncio.create_task(self._run(user_id, s))
        now = time.monotonic()
        objects, tables = arrange([t for t in s.tracks if worth_showing(t)], s.layout)
        cameras = self._diagnostics(user_id, s)
        supports = _layout_out(s.layout, s.layout.slabs)
        timing = None
        if s.environment:
            recent = [t for t in s.solves if now-t <= 30]
            timing = dict(s.published_timing, mode=s.sync_mode,
                          fps=(len(recent)-1)/(now-recent[0]) if len(recent)>1 else 0,
                          last_valid_age_s=now-s.last_good if s.last_good else None)
        return SpaceState(
            experiment=s.experiment.summary() if s.experiment else None,
            distances=measure(s.map.profiles, {}) if s.environment else None,
            timing=timing, mode="fixed" if s.environment else "handheld", environment_id=s.environment,
            scale_factor=s.frame.scale if s.frame else None,
            scale_objects=s.scale_objects,
            floor_level=float(-s.frame.translation[1] / s.frame.scale) if s.frame else None,
            world_up=_vec(s.frame.rotation[1]) if s.frame else None,
            keyframes=len(s.map.keyframes), map_ms=s.map_ms,
            placed_count=sum(c.placed for c in cameras),
            supports=supports.tables if supports else [],
            status=s.status,  # type: ignore[arg-type]
            message=s.message,
            map_version=s.map_version,
            scale_source="landmarks" if s.environment and "landmarks" in s.map.sources.values() else "board" if s.environment else s.scale_kind or "assumed",
            camera_heights=[] if s.environment else [CameraHeight(device_id=d, height_m=h) for d, h in s.camera_heights.items()],
            scale_references=s.scale_references,
            update_ms=s.update_ms,
            cameras=cameras,
            objects=[_object_out(t, now, _tint(s, t.position, t.size, t.yaw) if t.name == "table" else None) for t in objects],
            shelves=_shelves_out(s),
            layout=_colored(s, _layout_out(s.layout, tables)),
            coverage=s.coverage,
        )

    def _diagnostics(self, user_id: str, s: Session) -> list[SpaceCamera]:
        # Snapshot placement and tracking refer to the last solved round.
        # Mesh counts refer to the last published surface, even for offline phones.
        solved = {c.device_id: c for c in s.cameras}
        now = datetime.now(UTC)
        out = []
        for info in self.watch.cameras(user_id).cameras:
            if s.environment and (not info.latest_received or info.latest_received.environment_id != s.environment):
                continue
            c = solved.get(info.device_id)
            if c is None:
                c = SpaceCamera(device_id=info.device_id, name=info.name, placed=False)
                source = info.latest_received
                if source:
                    c.camera_role, c.environment_id = source.camera_role, source.environment_id
                    c.calibration = source.calibration_status
                    c.resolution = (source.frame_width, source.frame_height)
                    c.frame_sequence = source.frame_sequence
                    c.captured_at, c.received_at = source.captured_at, source.received_at
                    if s.environment and c.device_id in s.map.profiles:
                        c.calibration = "saved · awaiting verification"
            else:
                c = c.model_copy()
            c.online = info.online
            c.receiving = bool(info.last_seen and (now - info.last_seen).total_seconds() <= LIVE_VIEWER_SECONDS)
            if c.received_at:
                c.age_s = round(max(0, (now - c.received_at).total_seconds()), 2)
            if s.environment:
                c.receiving = bool(info.latest_received.rig_config and
                                   (now - info.latest_received.received_at).total_seconds() <= LIVE_VIEWER_SECONDS)
            if not c.receiving:
                c.placed = c.tracking = False
            c.triangles = s.triangles.get(c.device_id, 0)
            out.append(c)
        return out

    def surface(self, user_id: str) -> tuple[int, bytes]:
        s = self._sessions.get(user_id)
        return (s.map_version, s.map_bytes) if s else (0, b"")

    def paint(self, user_id: str, object_id: int) -> bytes | None:
        """The picture of one thing (JPEG)."""
        s = self._sessions.get(user_id)
        track = next((t for t in s.tracks if t.id == object_id), None) if s else None
        return encode(track.paint.image) if track is not None and track.paint is not None else None

    def reset(self, user_id: str) -> None:
        """Forget the model; it is rebuilt from the next images."""
        s = self._sessions.get(user_id)
        if s is not None:
            if s.environment:
                self.switch_mode(user_id, s.environment, s.map.profiles, s.sync_mode)
            else:
                self._restart(s)

    def forget_user(self, user_id: str) -> None:
        s = self._sessions.pop(user_id, None)
        if s is not None and s.task:
            s.task.cancel()

    async def close(self) -> None:
        for s in self._sessions.values():
            if s.task:
                s.task.cancel()

    def _session(self, user_id: str) -> Session:
        s = self._sessions.get(user_id)
        if s is None:
            if len(self._sessions) >= MAX_SESSIONS:
                idle = [u for u, x in self._sessions.items() if not x.environment and (x.task is None or x.task.done())]
                if idle:
                    del self._sessions[min(idle, key=lambda u: self._sessions[u].viewer_until)]
            s = self._sessions[user_id] = Session(SpaceMap(self.model))
            if self._record:
                s.recorder = Recorder(self._record)
                self._record = 0  # one bounded session per backend start
        return s

    def switch_mode(self, user_id: str, environment=None, profiles=None, sync_mode=None):
        # Never let an old worker publish into a different coordinate system.
        old = self._session(user_id)
        if old.task:
            old.task.cancel()
        if environment:
            from app.services.space.fixed_map import FixedMap
            mapping = FixedMap(self.model, profiles)
            if self.settings.rig_marker_free:
                from app.services.space.landmarks import References
                mapping.references = References(profiles, self.reference_repo, user_id, environment)
            if hasattr(self.watch, "rig_pool"):
                self.watch.rig_pool.bind(user_id, profiles)
        else:
            mapping = SpaceMap(self.model)
        self._sessions[user_id] = Session(
            mapping, environment=environment, sync_mode=sync_mode or self.settings.rig_sync, layout=Layout(fixed=bool(environment)), tracker=Tracker(fixed=bool(environment)),
            calibration_lock=old.calibration_lock, map_version=old.map_version+1, recorder=old.recorder,
        )

    def _restart(self, s: Session) -> None:
        # Replaced, not cleared: a round still running in a thread keeps the old objects.
        s.map, s.tracker, s.layout = SpaceMap(self.model), Tracker(), Layout()
        s.map_ms, s.scale_objects, s.triangles = None, [], {}
        s.frame = s.origin = s.forward = None
        s.votes.clear()
        s.table_tops.clear()
        s.floor.clear()
        s.above_floor = 0.0
        s.scale_references, s.last_map_at, s.map_dirty = 0, 0.0, False
        s.scale_kind = None
        s.up.clear()  # a new map has its own axes; the measured camera height stays valid
        s.map_bytes, s.map_version, s.coverage = b"", s.map_version + 1, None
        s.tracks, s.cameras, s.last_seq = [], [], {}
        s.mapped_by = set()
        s.poses, s.people, s.panels = {}, {}, {}
        s.scan, s.tints = None, {}
        s.last_placed_at = time.monotonic()

    # --- loop ------------------------------------------------------------------------
    async def _run(self, user_id: str, s: Session) -> None:
        s.last_placed_at = time.monotonic()
        while time.monotonic() < s.viewer_until:
            started = time.monotonic()
            try:
                if not await self._ready(s):
                    await asyncio.sleep(0.5)
                    continue
                await self._round(user_id, s)
                s.error_count = 0
            except Exception:
                s.error_count += 1
                logger.exception("3D space update failed")
                if s.error_count >= 3:
                    s.status, s.message = "error", "Updating the 3D model keeps failing. See the backend log."
                await asyncio.sleep(min(10, s.error_count))
            await asyncio.sleep(max(0.03, ROUND_SECONDS - (time.monotonic() - started)))

    async def _ready(self, s: Session) -> bool:
        for part, label in ((self.model, "3D model"), (self.vision, "detector")):
            if part.status == "ready":
                continue
            if part.status == "error":
                s.status, s.message = "error", part.error or f"The {label} could not be loaded."
                return False
            s.status = "loading"
            s.message = f"Loading the {label}"
            if part.status == "not_loaded":
                load = asyncio.create_task(asyncio.to_thread(part.load))
                while not load.done():
                    if part.status == "downloading":
                        s.message = "Downloading the 3D model (137 MB, first time only)"
                    await asyncio.sleep(0.3)
                await load
                if part is self.vision and self.recognizer is not None:
                    names = await asyncio.to_thread(self.recognizer.repos.items.distinct_names)
                    await asyncio.to_thread(self.vision.add_classes, names)
            return False
        return True

    async def _round(self, user_id: str, s: Session) -> None:
        if self.list_shelves is not None:
            s.shelves = self.list_shelves(user_id)
        if s.environment:
            try:
                await self._fixed_round(user_id, s)
                s.error_count = 0
            except ValueError as exc:
                s.verified_key = None
                s.status, s.message = "searching", str(exc)
                s.cameras, s.tracks = [], []
                if s.timing.get("started") and not s.timing.get("completed"):
                    s.timing["completed"] = datetime.now(UTC).isoformat()
                    s.update_ms = None
                if s.experiment:
                    s.experiment.sample(s, s.message)
            except Exception:
                s.verified_key = None
                if s.experiment:
                    s.experiment.sample(s, "Unexpected reconstruction failure")
                raise
            finally:
                # The UI polls while detection is running. Publish a group's
                # timings together with its results, never over the preceding group.
                s.published_timing = dict(s.timing)
            return
        live = self.watch.live_images(user_id)[:MAX_CAMERAS]
        if not live:
            s.status, s.message = "no_cameras", "No camera is online."
            s.cameras = []
            s.last_placed_at = time.monotonic()
            return
        if all(s.last_seq.get(c.device_id) == c.seq for c in live):
            return  # nothing new
        s.last_seq = {c.device_id: c.seq for c in live}
        started = time.monotonic()
        tracker = s.tracker
        # The map must see every frame it can (a skipped frame can lose the phone);
        # objects can wait. So detection runs beside the mapping, at its own pace,
        # and its finds are placed with the poses of the frames it looked at.
        if s.detecting is None and time.monotonic() - s.detected_at >= DETECT_SECONDS:
            s.detected_at = time.monotonic()
            s.detecting = asyncio.create_task(self._detect_all(user_id, live))
        mapped = await asyncio.to_thread(self._map, s, live)
        detected = None
        if s.detecting is not None and s.detecting.done():
            task, s.detecting = s.detecting, None
            detected = task.result()
        result = await asyncio.to_thread(self._solve, s, live, mapped, detected)
        if s.tracker is not tracker:
            return  # reset while this round was running
        s.cameras, s.tracks, placed = result
        s.mapped_by.update(c.device_id for c in s.cameras if c.placed)
        if placed:
            s.last_placed_at = time.monotonic()
            s.status, s.message = "live", ""
        elif not s.map.keyframes:
            s.status, s.message = "searching", "Hold the camera steady to start the model."
        else:
            s.status, s.message = "searching", "No camera sees the mapped area right now."
            # The cameras that built the map have stopped sending: the map may show
            # another place (or came from bad first images) and nothing would ever
            # be placed. A phone that was on the map and is only lost keeps it.
            orphaned = not s.mapped_by & {c.device_id for c in live}
            patience = restart_after(len(s.map.keyframes), orphaned)
            if time.monotonic() - s.last_placed_at > patience:
                logger.info("3D map: no camera recognized it for %.0f s; starting over", patience)
                self._restart(s)
        took = (time.monotonic() - started) * 1000
        s.update_ms = round(took if s.update_ms is None else 0.8 * s.update_ms + 0.2 * took, 1)

    async def _detect_all(self, user_id: str, live: list[LiveImage]):
        return live, [await self._detect(user_id, c) for c in live]

    async def _fixed_round(self, user_id: str, s: Session):
        from app.services.space.fixed_map import rectify
        from app.services.space.rig import validate_group

        if hasattr(self.watch, "rig_pool"):
            live, info = self.watch.rig_pool.select(user_id, s.environment, s.map.profiles, s.sync_mode)
            if not live:
                s.timing.update(buffers=info["buffers"], missing=info["missing"], waiting=info.get("warning"))
                if info.get("warning"):
                    s.timing["rejected"] = info
                    raise ValueError(info["warning"])
                if s.last_group_at is None or time.monotonic()-s.last_group_at > self.settings.rig_max_age_ms/1000:
                    s.timing["rejected"] = info
                    s.timing["waiting"] = "Waiting for fresh frames from " + ", ".join(info["missing"])
                    raise ValueError(s.timing["waiting"])
                return
            s.timing = info
        else:  # offline sources without a Watch registry
            live = self.watch.rig_images(user_id, s.environment)
        validate_group(live, s.environment)
        if not hasattr(self.watch, "rig_pool") and any(s.last_seq.get(c.device_id) == c.seq for c in live):
            return
        s.last_seq = {c.device_id: c.seq for c in live}
        from app.services.space.performance import report, signature
        started, cpu = time.monotonic(), time.process_time()
        s.timing["started"] = datetime.now(UTC).isoformat()
        consecutive = s.last_group_at is not None and started-s.last_group_at <= self.settings.rig_max_age_ms/1000
        s.last_group_at = started
        refs = s.map.references
        reusable = (self.settings.rig_reuse and not s.recorder and (not refs or refs.rows and not refs.moves)
                    and all(c.source.capture_session_id for c in live))
        key = await asyncio.to_thread(signature, s, live) if reusable else None
        if (key and consecutive and s.verified_key == key and s.last_good is not None
                and started-s.last_good < self.settings.rig_verify_s):
            s.timing["warning"] = "Identical frames · holding last verified geometry"
            if refs:
                s.timing["references"] = dict(refs.status)
            report(s, started, cpu, {}, reused=True)
            s.timing["completed"] = datetime.now(UTC).isoformat()
            if s.experiment:
                s.experiment.sample(s)
            return
        s.verified_key = None
        decode = time.monotonic()
        corrected = await asyncio.to_thread(rectify, live, s.map.profiles, s.environment)
        detect = time.monotonic()
        detections = [await self._detect(user_id, c) for c in corrected]
        solve = time.monotonic()
        s.cameras, s.tracks, placed = await asyncio.to_thread(self.solve_together, s, corrected, detections)
        report(s, started, cpu, dict(rectify_ms=(detect-decode)*1000, detection_ms=(solve-detect)*1000,
               depth_ms=s.map.depth_ms, fusion_ms=max(0.,(time.monotonic()-solve)*1000-s.map.depth_ms)))
        s.timing["completed"] = datetime.now(UTC).isoformat()
        if placed:
            s.verified_key = key
            s.last_good = time.monotonic()
            s.solves.append(s.last_good)
            s.status, s.message = "live", ""
        else:
            s.status, s.message = "searching", "Not enough reliable depth to build a surface."
        recent = [t for t in s.solves if time.monotonic()-t <= 30]
        s.timing["fps"] = (len(recent)-1)/(recent[-1]-recent[0]) if len(recent)>1 and recent[-1]>recent[0] else 0
        if s.experiment:
            s.experiment.sample(s, None if placed else s.message)

    def solve_together(self, s: Session, live: list[LiveImage], detections: list[list[DetectedObject]]):
        """Map and objects from the same frames, in that order: fixed rigs (which
        mask people before measuring) and offline replay."""
        now = time.monotonic()
        for c, found in zip(live, detections, strict=True):
            s.people[c.device_id] = (now, _people_boxes(found))
        try:
            mapped = self._map(s, live, detections) if s.environment else self._map(s, live)
        except ValueError as exc:
            if s.environment and s.recorder:
                failed = [_camera_out(c, None, None) for c in live]
                self._record_round(s, live, detections, failed, {}, [], str(exc))
            raise
        return self._solve(s, live, mapped, (live, detections))

    async def _detect(self, user_id: str, camera: LiveImage) -> list[DetectedObject]:
        found = await self.vision.detect_objects(camera.image.data)
        found = add_small_things(found, *await self._closeup(user_id, camera))
        if self.recognizer is not None:
            found = await self.recognizer.refine(user_id, camera.image.data, found)
        if self.outliner is not None and self._time_to_outline(user_id, camera):
            await asyncio.to_thread(self._outline, camera, found)
        return found

    async def _closeup(self, user_id: str, camera: LiveImage) -> tuple[list[DetectedObject], BoundingBox]:
        """A second look at one half of the picture, enlarged. The detector shrinks
        each picture, so keys or a phone across the room are a few pixels there.
        The halves take turns: the tracker remembers what the other one showed."""
        s = self._session(user_id)
        half = s.closeups[camera.device_id] = 1 - s.closeups.get(camera.device_id, 1)
        window = closeup_window(camera.image.width, camera.image.height, half)
        return await self.vision.detect_window(camera.image.data, window), window

    def _time_to_outline(self, user_id: str, camera: LiveImage) -> bool:
        s, now = self._sessions.get(user_id), time.monotonic()
        if s is None:
            return True
        mine = next((c for c in s.cameras if c.device_id == camera.device_id), None)
        if mine is not None and not mine.placed:
            return False  # finding its place again comes first
        if mine is not None and mine.moving and now - s.outlined.get(camera.device_id, -1e9) < OUTLINE_SECONDS:
            return False
        s.outlined[camera.device_id] = now
        return True

    def _outline(self, camera: LiveImage, found: list[DetectedObject]) -> None:
        things = [d for d in clean_detections([d for d in found if self._reportable(d)]) if d.name not in UNOUTLINED]
        if things:
            for d, mask in zip(things, self.outliner.outline(_picture(camera), [d.bounding_box for d in things]), strict=False):
                d.mask = mask

    def _map(self, s: Session, live: list[LiveImage], detections=None):
        """Place the cameras and grow the map; runs in a worker thread."""
        now = time.monotonic()
        images = []
        for c in live:
            with Image.open(io.BytesIO(c.image.data)) as img:
                rgb = img.convert("RGB")
            seen, people = s.people.get(c.device_id, (-1e9, []))
            images.append(CameraImage(c.device_id, rgb, people if now - seen < PEOPLE_SECONDS else []))
        if detections and self.settings.rig_marker_free:
            for image, found in zip(images, detections, strict=True):
                image.exclusions = [(b.x,b.y,b.width,b.height) for d in found if (b := d.bounding_box)]
        space_map = s.map
        try:
            result = space_map.update(images)
        finally:
            if getattr(space_map, "references", None):
                s.timing["references"] = dict(space_map.references.status)
        s.map_dirty |= result.map_changed
        for c in live:
            if (p := result.placed.get(c.device_id)) is not None:
                s.poses[(c.device_id, c.seq)] = p
        for key in list(s.poses)[:-KEEP_POSES]:
            del s.poses[key]
        for shelf in s.shelves:
            p = result.placed.get(shelf.device_id)
            if p is None or p.moving or shelf.state not in TRUSTED_STATES:
                continue  # the panel stays where it was
            if (corners := panel(shelf.zone, p.view)) is not None:
                s.panels[shelf.id] = corners
        return result

    def _solve(self, s: Session, live: list[LiveImage], result, detected):
        """Lift what was detected into the space and track it; runs in a worker
        thread. `detected` is (cameras, detections) of frames mapped this round
        or a little earlier, or None while the detector is still busy."""
        space_map, tracker, layout = s.map, s.tracker, s.layout
        now = time.monotonic()
        seen_live, kept = [], []
        if detected is not None:
            seen_live, detections = detected
            for c, found in zip(seen_live, detections, strict=True):
                s.people[c.device_id] = (now, _people_boxes(found))
            kept = [clean_detections([d for d in found if self._reportable(d)]) for found in detections]
            then = {c.device_id: p for c in seen_live if (p := s.poses.get((c.device_id, c.seq))) is not None}
            if not s.environment:  # a fixed rig's scale comes from its board
                self._collect_scale(s, seen_live, kept, then)
        if result.placed and (s.frame is None or (s.map_dirty and now - s.last_map_at > MAP_SECONDS)):
            rebuilding = time.monotonic()
            self._rebuild(s, space_map, tracker, layout)
            s.map_ms = round(1000 * (time.monotonic() - rebuilding), 2)
            s.last_map_at, s.map_dirty = now, False

        def view_of(p):
            return p.view.moved(s.frame.pose(p.view.c2w), s.frame.scale)

        views = {
            c.device_id: view_of(p)
            for c in live
            if (p := result.placed.get(c.device_id)) is not None and s.frame is not None
        }
        tracks = list(s.tracks) if s.tracker is tracker else []
        if not views:
            tracks = [t for t in tracker.tracks if t.confirmed and t.kind != "person"]
            for t in tracks:  # nothing is in view while no camera knows where it is
                t.visible, t.cameras = False, set()
        elif detected is not None and s.frame is not None:
            looked: dict[str, View] = {}
            per_camera, observations, masks = [], [], {}
            for c, found in zip(seen_live, kept, strict=True):
                p = s.poses.get((c.device_id, c.seq))
                if p is None:
                    continue
                view = looked[c.device_id] = view_of(p)
                lifted = [(x, d.bounding_box, view) for d in found if (x := lift(d, view, c.device_id)) is not None]
                if s.environment and self.settings.rig_multiview:
                    by_box = {id(d.bounding_box): d for d in found}
                    for x, box, _ in lifted:
                        x.identity_score = by_box[id(box)].identity_score
                        masks[id(box)] = by_box[id(box)].mask
                per_camera.append([x for x, _, _ in lifted])
                observations += lifted
                _add_looks(_picture(c), found, lifted)
            if not s.environment:
                self._check_floor(s, per_camera)
            if looked:
                if s.environment and self.settings.rig_multiview:
                    from app.services.space.multiview import associate
                    bound = s.timing.get("upper_ms")
                    if bound is not None and bound <= self.settings.rig_good_ms:
                        error = max(m["pose_error_px"] for m in space_map.metrics.values())
                        seen, s.timing["geometry"] = associate(observations, tracker.tracks, bound, error, masks)
                    else:
                        s.timing["geometry"] = dict(matches=[], reasons={"uncertain sync": 1})
                        seen = merge_sightings(per_camera)
                else:
                    if s.environment:
                        refine_centers(observations)
                    seen = merge_sightings(per_camera)
                face_tables(seen)
                tracks = tracker.update(seen, list(looked.values()), now)
        cameras = [_camera_out(c, views.get(c.device_id), result.placed.get(c.device_id)) for c in live]
        for camera in cameras:
            if s.environment:
                camera.calibration = space_map.sources.get(camera.device_id, "board verified")
                if note := space_map.notes.get(camera.device_id):  # e.g. "slightly moved, calibration kept"
                    camera.calibration += f" · {note}"
                for name, value in space_map.metrics[camera.device_id].items():
                    setattr(camera, name, value)
            camera.alignment_error = space_map.alignment.get(camera.device_id)
            camera.tracking = any(t.visible and camera.device_id in t.cameras for t in tracker.tracks)
            camera.triangles = s.triangles.get(camera.device_id, 0)
            if not s.environment and not camera.placed:
                image = next(c.image for c in live if c.device_id == camera.device_id)
                camera.hint = unplaced_hint(image, camera.alignment_error, MAX_ALIGN_ERROR, len(live) - 1)
        if detected is not None:
            found = {c.device_id: x for c, x in zip(seen_live, detected[1], strict=True)}
            self._record_round(s, live, [found.get(c.device_id, []) for c in live], cameras, result.placed, tracks)
        return cameras, list(tracks), bool(views)

    def _record_round(self, s, live, detections, cameras, placed, tracks, rejected=None):
        mode = "fixed" if s.environment else "handheld"
        if s.recorder and self.settings.space_record_mode == mode:
            try:
                s.recorder.write(live, detections, cameras, placed, s.frame, tracks, s.layout,
                                 s.map.profiles if s.environment else None, rejected)
            except Exception:
                logger.exception("Stopping local 3D recording")
                s.recorder = None

    def _reportable(self, d: DetectedObject) -> bool:
        if d.name == "person":
            return d.confidence >= self.settings.person_confidence
        return d.confidence >= (SCENE_CONFIDENCE if d.name in FURNITURE else self.vision.min_confidence(d.name))

    # --- frame: gravity, scale, floor ----------------------------------------------------
    def _collect_scale(self, s: Session, live, kept, placed) -> None:
        for c, found in zip(live, kept, strict=True):
            p = placed.get(c.device_id)
            if p is not None:
                s.votes.extend(
                    (d.name, longest_side(d, p.view), d.confidence)
                    for d in found
                    if fully_in_frame(d) and d.confidence >= 0.35
                )

    @staticmethod
    def _check_floor(s: Session, per_camera: list[list[Sighting]]) -> None:
        """Cameras often see only a tabletop. Then the lowest surface is the table,
        not the floor: a "table" with its top at ground level gives that away."""
        s.table_tops.extend(x.position[1] + x.size[1] for found in per_camera for x in found if x.name == "table")
        if len(s.table_tops) < 3:
            return
        top = float(np.median(s.table_tops))
        if s.above_floor == 0.0 and top < 0.2:
            s.above_floor = TABLE_HEIGHT
        elif s.above_floor and top > 1.6 * TABLE_HEIGHT:
            s.above_floor = 0.0  # the real floor has come into view since
        else:
            return
        s.table_tops.clear()
        s.map_dirty = True
        s.last_map_at = 0.0
        # Keep what was found: the rebuild this forces moves every track with the
        # frame (Tracker.transform), which also stands tables and chairs back on the
        # real floor. Clearing them made everything vanish for a few seconds.

    def _rebuild(self, s: Session, space_map: SpaceMap, tracker: Tracker, layout: Layout) -> None:
        """Re-derive the space frame from the whole map, then redraw the surfaces.
        Origin and heading stay fixed so the view never jumps."""
        surface = space_map.surface()
        points = surface.vertices
        if len(points) < 100:
            return
        poses = space_map.camera_poses()
        if s.environment:
            s.frame = Similarity.identity()
            self._publish_surface(s, space_map, surface, poses, tracker, layout)
            return
        up, share = estimate_up(points, poses)
        up = s.up.update(up, share > 0)
        if s.origin is None:
            s.origin, s.forward = np.median(points, axis=0), poses[0][:3, 2].copy()
        rotation = upright_rotation(up, s.forward)
        unit = points @ rotation.T
        scale, kind = self._handheld_scale(s, space_map, rotation, unit, surface.triangles, poses)
        if kind != s.scale_kind:
            s.floor.clear()  # remembered floor levels were measured at the old scale
        s.scale_kind = kind
        upright = scale * unit
        level = floor_height(upright, surface.triangles)
        level = floor_level(upright[:, 1]) if level is None else level
        shift = -scale * (rotation @ s.origin)
        # The level is remembered relative to the origin, the one point that stays put.
        shift[1] = s.above_floor + shift[1] - s.floor.settle(level + shift[1])
        frame = Similarity(scale, rotation, shift)
        if s.frame is not None:
            tracker.transform(s.frame.inverse().then(frame))
        s.scale_objects = sorted({n for n, size, _ in s.votes if n in KNOWN_SIZES and size > 1e-6})
        s.frame = frame
        placed = Surface(frame.points(points), surface.colors, surface.triangles)
        self._publish_surface(s, space_map, placed, poses, tracker, layout)

    def _handheld_scale(self, s, space_map, rotation, unit, triangles, poses) -> tuple[float, str]:
        """Meters per map unit, and where that comes from. Tape-measured camera
        heights beat known-size objects, which beat a guess. The scale only moves
        for a real change, so the room doesn't breathe."""
        votes, s.scale_references = scale_from_sizes(list(s.votes))
        distance = ASSUMED_DEPTH / float(np.median(np.linalg.norm(unit - rotation @ poses[0][:3, 3], axis=1)))
        provisional = s.frame.scale if s.frame else votes or distance
        if votes is not None:
            target, kind = votes, "objects"
        else:
            # A guess. Phones stand or are held about TYPICAL_CAMERA_HEIGHT above the
            # floor wherever they look; how far the scene is depends on the room, so
            # that is only the last resort (a camera across a room shrank it by half).
            placed = getattr(space_map, "placements", {}).keys()
            target = self._scale_from_heights(s, space_map, rotation, unit, triangles, provisional,
                                              dict.fromkeys(placed, TYPICAL_CAMERA_HEIGHT), floor_seen=True) or distance
            kind = "assumed"
        if s.camera_heights:
            measured = self._scale_from_heights(s, space_map, rotation, unit, triangles, provisional, s.camera_heights)
            if measured is not None:
                target, kind = measured, "measured"
        previous = s.frame.scale if s.frame else None
        if previous is not None and not better(kind, s.scale_kind):
            return previous, s.scale_kind  # e.g. the measured cameras are out of view this time
        return steady_scale(previous, s.scale_kind, target, kind), kind

    @staticmethod
    def _scale_from_heights(s, space_map, rotation, unit, triangles, provisional, heights, floor_seen=False) -> float | None:
        """The scale that puts cameras at the given heights above the floor: the
        median over the cameras that can tell, so one wrong reading can't skew it.
        `floor_seen`: only trust a clear, level floor surface (for a guess)."""
        if s.above_floor:  # the lowest surface is a table, not the floor
            if not floor_seen:
                return None  # a tape measure counts from the real floor; don't mix in a guess
            heights = {d: h - s.above_floor for d, h in heights.items()}  # a guess stays a guess, from the table
        upright = provisional * unit
        level = floor_height(upright, triangles)
        if level is None:
            if floor_seen:
                return None
            level = floor_level(upright[:, 1])  # as the rebuild itself does
        placements = getattr(space_map, "placements", {})
        scales = []
        for device, height in heights.items():
            placement = placements.get(device)
            c2w = placement.view.c2w if placement else next(
                (k.view.c2w for k in reversed(space_map.keyframes) if getattr(k, "device_id", None) == device), None)
            if c2w is not None:
                scale = scale_from_height(height, provisional * float((rotation @ c2w[:3, 3])[1]), level, provisional)
                if scale is not None:
                    scales.append(scale)
        return float(np.median(scales)) if scales else None

    def set_camera_height(self, user_id: str, device_id: str | None, height_m: float | None) -> None:
        """Automatic mode: how high a camera is above the floor (tape-measured or
        a good estimate), which gives the room its true size. Several cameras can
        have one; the scale follows their median. No height forgets that camera's,
        no camera forgets them all."""
        s = self._session(user_id)
        if s.environment:
            raise ValueError("Fixed cameras take their size from the calibration board.")
        if device_id is None:
            s.camera_heights.clear()
        elif height_m:
            s.camera_heights[device_id] = float(height_m)
        else:
            s.camera_heights.pop(device_id, None)
        if not s.camera_heights and s.scale_kind == "measured":
            s.scale_kind = None  # fall back to the next best source at once
        s.last_map_at, s.map_dirty = 0.0, True

    def _publish_surface(self, s, space_map, placed, poses, tracker, layout):
        s.triangles = getattr(space_map, "triangles_by_device", {}).copy()
        if not s.environment:
            layout.table_heights = GUESSED_TABLE_HEIGHTS.get(s.scale_kind or "assumed", TABLE_HEIGHTS)
            layout.wall_top = GUESSED_WALL_TOPS.get(s.scale_kind or "assumed", MIN_WALL_TOP)
        layout.update(placed, tracker.tracks)
        cameras = np.array([s.frame.points(p[:3, 3]) for p in poses])
        s.coverage = _coverage_out(coverage.measure(placed, cameras, layout))
        s.map_bytes = pack_surface(placed)
        s.scan, s.tints = placed, {}
        s.map_version += 1


def closeup_window(width: int, height: int, half: int) -> BoundingBox:
    start = half * (1 - CLOSEUP_SHARE)
    if height > width:
        return BoundingBox(x=0, y=start, width=1, height=CLOSEUP_SHARE)
    return BoundingBox(x=start, y=0, width=CLOSEUP_SHARE, height=1)


def add_small_things(found: list[DetectedObject], close: list[DetectedObject], window: BoundingBox) -> list[DetectedObject]:
    """Both looks together. Only whole items are taken from the close-up: big things
    are better judged in the full picture, and one cut by the window's edge has the
    wrong size."""
    out = list(found)
    for d in close:
        b = d.bounding_box
        if b is None or d.name == "person" or d.name in FURNITURE:
            continue
        cut = any(
            abs(side - edge) < 0.005 and 0.005 < edge < 0.995
            for side, edge in (
                (b.x, window.x), (b.y, window.y),
                (b.x + b.width, window.x + window.width), (b.y + b.height, window.y + window.height),
            )
        )  # fmt: skip
        if cut or max(b.width, b.height) > 0.35:
            continue
        twin = next((
            i for i, o in enumerate(out)
            if o.name == d.name and o.bounding_box and (iou(o.bounding_box, b) > 0.3 or containment(b, o.bounding_box) > 0.75)
        ), None)  # fmt: skip
        if twin is None:
            out.append(d)
        elif d.confidence > out[twin].confidence:
            out[twin] = d
    return out


def _people_boxes(found: list[DetectedObject]) -> list[tuple[float, float, float, float]]:
    return [
        (b.x, b.y, b.width, b.height)
        for d in found
        if d.name == "person" and d.confidence >= PEOPLE_MASK_CONFIDENCE and (b := d.bounding_box)
    ]


def pack_surface(s: Surface) -> bytes:
    """Little-endian: uint32 vertices n, uint32 triangles m, n*3 float32 positions,
    m*3 uint32 indices, n*3 uint8 colors."""
    return b"".join(
        (
            struct.pack("<II", len(s.vertices), len(s.triangles)),
            s.vertices.astype("<f4").tobytes(),
            s.triangles.astype("<u4").tobytes(),
            s.colors.astype(np.uint8).tobytes(),
        )
    )


def _vec(v: np.ndarray) -> tuple[float, float, float]:
    return (round(float(v[0]), 4), round(float(v[1]), 4), round(float(v[2]), 4))


def _camera_out(c: LiveImage, view: View | None, placement) -> SpaceCamera:
    out = SpaceCamera(device_id=c.device_id, name=c.name, location_name=c.location_name, placed=view is not None)
    out.sequence = c.seq
    out.resolution = (c.image.width, c.image.height)
    if source := c.source:
        out.camera_role, out.environment_id = source.camera_role, source.environment_id
        out.captured_at, out.received_at = source.captured_at, source.received_at
        out.frame_sequence, out.calibration = source.frame_sequence, source.calibration_status
    if view is None:
        return out
    h, w = view.depth.shape
    out.position = _vec(view.c2w[:3, 3])
    out.right, out.up, out.forward = _vec(view.c2w[:3, 0]), _vec(-view.c2w[:3, 1]), _vec(view.c2w[:3, 2])
    out.fov_y = round(float(np.degrees(2 * np.arctan(h / 2 / view.k[1, 1]))), 1)
    out.aspect = round(w / h, 4)
    out.matched_with = sorted(placement.matched_with)
    out.moving = placement.moving
    return out


def restart_after(keyframes: int, orphaned: bool = False) -> float:
    """How long a map may go unrecognized before it is started over. A map no
    camera still sending was ever placed on is given up quickly, however big."""
    patience = KEEP_SECONDS if keyframes >= KEEP_KEYFRAMES else RESTART_SECONDS * keyframes
    return min(patience, ORPHAN_SECONDS) if orphaned else patience


def _shelves_out(s: Session) -> list[SpaceShelf]:
    """Shelves whose camera has been placed in the model at some point."""
    if s.frame is None:
        return []
    return [
        SpaceShelf(
            id=x.id,
            product=x.product,
            status=x.status,
            level=x.level,
            state=x.state,
            corners=tuple(_vec(p) for p in s.frame.points(s.panels[x.id])),
        )
        for x in s.shelves
        if x.id in s.panels
    ]


def worth_showing(t) -> bool:
    """Wait until a thing has been seen a few times; one-off detections flicker.
    Once shown it stays, even if its confidence dips."""
    t.shown = t.shown or t.kind == "person" or t.established
    return t.shown


def _layout_out(layout: Layout, tables: list[Slab]) -> SpaceLayout | None:
    if layout.heading is None or layout.floor is None:
        return None

    def point(x: float, z: float) -> tuple[float, float]:
        p = layout.to_space(np.array([x, z]))
        return round(float(p[0]), 3), round(float(p[1]), 3)

    lo, hi = layout.floor
    out = SpaceLayout(
        yaw=round(-layout.heading, 4), floor_center=point(*(lo + hi) / 2), floor_size=tuple(np.round(hi - lo, 3).tolist())
    )
    for w in layout.walls:
        ends = [(w.offset, w.lo), (w.offset, w.hi)]
        a, b = ends if w.axis == 0 else [e[::-1] for e in ends]
        out.walls.append(SpaceWall(id=w.id, start=point(*a), end=point(*b)))
    for t in tables:
        x, z = point(*(t.lo + t.hi) / 2)
        size = (round(float(t.hi[0] - t.lo[0]), 3), round(t.height, 3), round(float(t.hi[1] - t.lo[1]), 3))
        out.tables.append(SpaceTable(id=t.id, position=(x, 0.0, z), size=size, yaw=out.yaw, inferred=t.inferred))
    return out


def _coverage_out(c: coverage.Coverage | None) -> SpaceCoverage | None:
    if c is None:
        return None
    gap = c.biggest_gap()
    return SpaceCoverage(
        center=(round(float(c.center[0]), 3), round(float(c.center[1]), 3)),
        seen=[bool(x) for x in c.seen],
        reach=[round(float(r), 3) for r in c.reach],
        scanned=round(c.scanned, 3),
        gap_bearing=None if gap is None else round(gap[0], 4),
        gap_slices=0 if gap is None else gap[1],
    )


def _picture(camera: LiveImage) -> Image.Image:
    with Image.open(io.BytesIO(camera.image.data)) as img:
        return img.convert("RGB")


def _add_looks(picture: Image.Image, found: list[DetectedObject], lifted: list) -> None:
    """Color and picture of each thing, from its outline."""
    if not any(d.mask is not None for d in found):
        return
    pixels = np.asarray(picture)
    people = [d.bounding_box for d in found if d.name == "person" and d.bounding_box]
    outlines = {id(d.bounding_box): d.mask for d in found}
    for x, box, view in lifted:
        mask = outlines.get(id(box))
        if mask is None or mask.shape != pixels.shape[:2]:
            continue
        x.color = main_color(pixels, mask)
        if any(iou(box, p) > 0 for p in people):
            continue  # a hand, or someone on the screen
        if x.name in TOP_PAINTED:
            x.paint = paint_top(pixels, mask, view, x.position, x.size, x.yaw, x.color)
        elif x.name in FRONT_PAINTED:
            x.paint = paint_front(pixels, mask, x.color)


def _tint(s: Session, position, size, yaw: float) -> str | None:
    """Color of a tabletop in the scan."""
    if s.scan is None:
        return None
    key = (*np.round(position, 1), *np.round(size, 1))
    if key not in s.tints:
        p = s.scan.vertices - np.asarray(position)
        c, n = np.cos(yaw), np.sin(yaw)
        across, along = c * p[:, 0] - n * p[:, 2], n * p[:, 0] + c * p[:, 2]
        on = (np.abs(across) < size[0] / 2) & (np.abs(along) < size[2] / 2) & (np.abs(p[:, 1] - size[1]) < 0.05)
        s.tints[key] = hex_color(surface_color(s.scan.vertices, s.scan.colors, on))
    return s.tints[key]


def _colored(s: Session, layout: SpaceLayout | None) -> SpaceLayout | None:
    if layout is not None and s.scan is not None:
        for t in layout.tables:
            t.color = _tint(s, t.position, t.size, t.yaw)
        if "floor" not in s.tints:
            s.tints["floor"] = hex_color(surface_color(s.scan.vertices, s.scan.colors, np.abs(s.scan.vertices[:, 1]) < 0.05))
        layout.floor_color = s.tints["floor"]
    return layout


def _object_out(t, now: float, tint: str | None = None) -> SpaceObject:
    visible = t.visible or (t.kind != "person" and now - t.last_seen < BLINK_SECONDS)
    return SpaceObject(
        id=t.id,
        name=t.name,
        kind=t.kind,
        position=_vec(t.position),
        size=_vec(t.size),
        yaw=round(float(t.yaw), 3),
        velocity=_vec(t.velocity if t.visible else np.zeros(3)),
        confidence=round(min(1.0, t.confidence), 3),
        spatial_score=t.spatial_score if t.visible else None,
        visible=visible,
        cameras=sorted(t.cameras or t.seen_by) if visible else [],
        seconds_since_seen=round(max(0.0, now - t.last_seen), 1),
        color=None if t.kind == "person" else tint or hex_color(t.color),
        paint=t.paint_version if t.paint is not None else 0,
        paint_face=t.paint.face if t.paint is not None else None,
        on=t.on,
    )
