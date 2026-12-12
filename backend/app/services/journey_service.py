"""One item's path: where it stayed, for how long, and when it left.

Built only from stored memories. Watch mode saves an observation when an item
appears or moves, but a disappearance is kept in the frame's metadata, so both
are combined here. Nothing is inferred: without a recorded disappearance a stop
has no `left_at`, and the time between two stops is simply unknown.
"""

from __future__ import annotations

from datetime import UTC, datetime

from app.repositories.base import Row
from app.schemas.journey import JourneyStop, ObjectJourney
from app.schemas.observations import ObservationOut
from app.services.memory_service import MemoryService

FRAME_BATCH = 200


def object_journey(memory: MemoryService, user_id: str, object_id: str) -> ObjectJourney:
    history = memory.get_object_history(user_id, object_id)
    if not history.observations:
        return ObjectJourney(object=history.object, stops=[])
    frames = _frames_since(memory, user_id, history.observations[0].observed_at)
    return ObjectJourney(
        object=history.object, stops=build_stops(history.object.name, history.observations, frames)
    )


def build_stops(name: str, observations: list[ObservationOut], frames: list[Row]) -> list[JourneyStop]:
    by_frame: dict[str, list[ObservationOut]] = {}
    for obs in observations:
        by_frame.setdefault(str(obs.frame_id), []).append(obs)

    stops: list[JourneyStop] = []
    for frame in sorted(frames, key=_when):
        meta = frame.get("metadata") or {}
        device = meta.get("device_id")
        seen = by_frame.get(frame["id"])
        if seen:
            if stops and stops[-1].device_id == device and _has(name, meta, "changes", "moved"):
                _still_there(stops[-1], _when(frame))  # tracked in the old place until it moved
            _add_sighting(stops, seen, device, meta.get("camera_name"))
            continue
        # Saved because of something else, but it also says whether this camera
        # still had the item. That concerns the latest stop on the same camera.
        last = next((s for s in reversed(stops) if s.device_id == device), None)
        if last is None or last.left_at is not None:
            continue
        if any(str(v).lower() == name.lower() for v in meta.get("visible") or []):
            _still_there(last, _when(frame))
        elif _has(name, meta, "disappeared", "disappeared"):
            last.left_at = _when(frame)
    return stops


def _still_there(stop: JourneyStop, at: datetime) -> None:
    if stop.left_at is None:
        stop.last_seen = max(stop.last_seen, at)


def _add_sighting(
    stops: list[JourneyStop], seen: list[ObservationOut], device: str | None, camera: str | None
) -> None:
    current = stops[-1] if stops else None

    def stays(obs: ObservationOut) -> bool:
        return (
            current is not None
            and current.left_at is None
            and current.device_id == device
            and current.location == obs.location_description
        )

    # Several things with this name in one picture: follow the one that stayed put,
    # otherwise the most certain one, rather than inventing moves between them.
    obs = max(seen, key=lambda o: (stays(o), o.confidence))
    if stays(obs):
        current.last_seen = obs.observed_at
        current.sightings += 1
        current.look_alikes = max(current.look_alikes, len(seen) - 1)
        current.camera_name = camera or current.camera_name
        current.observation = obs
        return
    stops.append(
        JourneyStop(
            id=obs.id,
            device_id=device,
            camera_name=camera,
            location=obs.location_description,
            first_seen=obs.observed_at,
            last_seen=obs.observed_at,
            look_alikes=len(seen) - 1,
            observation=obs,
        )
    )


def _has(name: str, meta: dict, key: str, kind: str) -> bool:
    """The frame's `key` list holds a `kind` event for this item."""
    return any(
        c.get("kind") == kind and str(c.get("object_name", "")).lower() == name.lower()
        for c in meta.get(key) or []
    )


def _frames_since(memory: MemoryService, user_id: str, start: datetime) -> list[Row]:
    found: dict[str, Row] = {}
    offset = 0
    while batch := memory.repos.frames.list(user_id, FRAME_BATCH, offset):  # newest first
        offset += len(batch)
        found.update({f["id"]: f for f in batch if _when(f) >= start})
        if _when(batch[-1]) < start:
            break
    return list(found.values())


def _when(frame: Row) -> datetime:
    value = frame["captured_at"]
    at = datetime.fromisoformat(value) if isinstance(value, str) else value
    return at if at.tzinfo else at.replace(tzinfo=UTC)
