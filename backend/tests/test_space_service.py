"""3D space service: when a map is started over.

The network and detector aren't loaded; each round's result is scripted."""

from __future__ import annotations

import asyncio
import types

import pytest

from app.schemas.space import SpaceCamera
from app.services.space import space_service as service_module
from app.services.space.space_service import Session, SpaceService
from app.services.watch_service import LiveImage


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def monotonic(self) -> float:
        return self.now


class FakeWatch:
    def __init__(self) -> None:
        self.live: list[str] = []
        self.seq = 0

    def live_images(self, user_id: str) -> list[LiveImage]:
        self.seq += 1  # every camera sent a new frame
        return [LiveImage(d, None, None, self.seq, None) for d in self.live]  # type: ignore[arg-type]


class Scanned:
    """Stands in for a SpaceMap with a whole room of keyframes."""

    keyframes = [object()] * 20


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    c = Clock()
    monkeypatch.setattr(service_module, "time", types.SimpleNamespace(monotonic=c.monotonic))
    return c


def rig(placed: set[str]) -> tuple[SpaceService, Session, FakeWatch]:
    """A service whose rounds place exactly the cameras in `placed`."""
    watch = FakeWatch()
    service = SpaceService(None, watch, None, None)  # type: ignore[arg-type]

    async def detect(user_id, camera):
        return []

    def solve(s, live, detections):
        cameras = [SpaceCamera(device_id=c.device_id, placed=c.device_id in placed) for c in live]
        return cameras, [], any(c.placed for c in cameras)

    service._detect = detect  # type: ignore[method-assign]
    service._solve = solve  # type: ignore[method-assign]
    return service, Session(Scanned()), watch  # type: ignore[arg-type]


def run(service: SpaceService, s: Session, clock: Clock, seconds: float) -> None:
    for _ in range(int(seconds / 0.5)):
        clock.now += 0.5
        asyncio.run(service._round("u", s))


def test_a_new_camera_starts_over_once_the_mapping_camera_has_gone(clock: Clock):
    """One camera scanned a room and stopped; a phone elsewhere starts. Nothing
    on the old map looks like it, so waiting for a match would take minutes."""
    placed = {"warm"}
    service, s, watch = rig(placed)
    watch.live = ["warm"]
    run(service, s, clock, 3)
    assert s.status == "live"
    watch.live = ["room"]  # warm went silent; room is never recognized
    run(service, s, clock, 20)
    assert not isinstance(s.map, Scanned)  # started over, from room's images


def test_a_phone_lost_for_a_while_keeps_its_scanned_room(clock: Clock):
    placed = {"phone"}
    service, s, watch = rig(placed)
    watch.live = ["phone"]
    run(service, s, clock, 3)
    placed.clear()  # walked somewhere the map doesn't show
    run(service, s, clock, 60)
    assert isinstance(s.map, Scanned) and s.status == "searching"


def test_a_new_camera_does_not_drop_the_map_while_a_mapped_one_still_sends(clock: Clock):
    placed = {"fixed"}
    service, s, watch = rig(placed)
    watch.live = ["fixed"]
    run(service, s, clock, 3)
    placed.clear()  # someone blocks the fixed camera's view
    watch.live = ["fixed", "phone"]
    run(service, s, clock, 60)
    assert isinstance(s.map, Scanned)
