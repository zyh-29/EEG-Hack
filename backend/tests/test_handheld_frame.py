"""Automatic mode: the space frame stays steady between rebuilds, and a
tape-measured camera height gives the room its true size."""

from types import SimpleNamespace

import numpy as np
import pytest

from app.services.space.handheld_frame import SteadyUp, better, scale_from_height, steady_scale
from app.services.space.mapper import Surface
from app.services.space.space_service import Session, SpaceService
from tests.test_space_coverage import full_room

UNITS = 2.7  # meters per map unit in the made-up network output


def test_same_source_noise_is_ignored_and_big_changes_are_eased_in():
    assert steady_scale(None, None, 2.0, "assumed") == 2.0
    assert steady_scale(2.0, "objects", 2.06, "objects") == 2.0  # 3%: noise
    assert steady_scale(2.0, "objects", 3.0, "objects") == pytest.approx(2.3)  # +50%: at most 15% a step
    assert steady_scale(2.0, "objects", 1.0, "objects") == pytest.approx(1.7)


def test_a_better_source_is_taken_at_once():
    assert steady_scale(2.0, "assumed", 3.0, "objects") == 3.0
    assert steady_scale(2.0, "objects", 2.9, "measured") == 2.9
    assert better("measured", "objects") and better("objects", "objects") and not better("assumed", "objects")


def test_camera_height_sets_the_scale():
    # Upright at scale 2: camera 0.6 above the floor; it really is 1.2 m.
    assert scale_from_height(1.2, camera_y=0.8, floor_y=0.2, scale=2.0) == pytest.approx(4.0)
    assert scale_from_height(1.2, camera_y=0.25, floor_y=0.2, scale=2.0) is None  # floor not really below it


def tilt(degrees):
    a = np.radians(degrees)
    return np.array([[1, 0, 0], [0, np.cos(a), -np.sin(a)], [0, np.sin(a), np.cos(a)]])


def test_up_is_held_when_no_surface_is_clear():
    up = SteadyUp()
    floor_up = np.array([0.0, 1.0, 0.0])
    assert np.allclose(up.update(floor_up, True), floor_up)
    # The phones look 30 degrees down: their own up axis is that far off.
    assert np.allclose(up.update(tilt(30) @ floor_up, False), floor_up)


def test_a_different_up_must_repeat_before_it_is_taken():
    up = SteadyUp()
    up.update(np.array([0.0, 1.0, 0.0]), True)
    other = tilt(25) @ np.array([0.0, 1.0, 0.0])
    assert np.allclose(up.update(other, True), [0, 1, 0])  # once: a wall or a ramp
    assert np.allclose(up.update(other, True), other)  # twice in a row: real


def test_small_up_changes_are_followed_gently():
    up = SteadyUp()
    up.update(np.array([0.0, 1.0, 0.0]), True)
    nudged = up.update(tilt(4) @ np.array([0.0, 1.0, 0.0]), True)
    angle = np.degrees(np.arccos(nudged @ [0, 1, 0]))
    assert 0.5 < angle < 2.0


# --- the service ------------------------------------------------------------------
class FakeMap:
    """A scanned room in network units, with one placed camera."""

    def __init__(self, room: Surface, camera: np.ndarray, units: float = UNITS):
        self.room, self.units = room, units
        self.c2w = camera.copy()
        self.keyframes = [SimpleNamespace(device_id="cam-a", view=SimpleNamespace(c2w=self._pose()))]
        self.placements = {"cam-a": SimpleNamespace(view=SimpleNamespace(c2w=self._pose()))}

    def _pose(self):
        pose = self.c2w.copy()
        pose[:3, 3] /= self.units
        return pose

    def surface(self):
        return Surface(self.room.vertices / self.units, self.room.colors, self.room.triangles)

    def camera_poses(self):
        return [self._pose()]


def camera(height=1.2, down=20.0):
    pose = np.eye(4)
    pose[:3, :3] = tilt(-down) @ np.diag([1.0, -1.0, -1.0])  # looking along -z, pitched down
    pose[:3, 3] = [2.5, height, 2.0]
    return pose


def rebuild(service, s, space_map):
    service._rebuild(s, space_map, s.tracker, s.layout)


def camera_height_in_space(s, space_map):
    return float(s.frame.points(space_map.camera_poses()[0][:3, 3])[1])


def test_room_size_comes_from_the_measured_camera_height():
    space_map = FakeMap(full_room(), camera(height=1.2))
    service = SpaceService(None, None, None, None)  # type: ignore[arg-type]
    s = Session(space_map)  # type: ignore[arg-type]
    rebuild(service, s, space_map)
    assert s.scale_kind == "assumed"
    assumed = s.frame.scale

    service._sessions["u"] = s
    service.set_camera_height("u", "cam-a", 1.2)
    rebuild(service, s, space_map)
    assert s.scale_kind == "measured"
    assert s.frame.scale == pytest.approx(UNITS, rel=0.03)
    assert camera_height_in_space(s, space_map) == pytest.approx(1.2, abs=0.05)
    assert abs(assumed - UNITS) > 0.1 * UNITS  # the guess alone was clearly off

    service.set_camera_height("u", None, None)
    rebuild(service, s, space_map)
    assert s.scale_kind == "assumed"


def test_the_room_does_not_breathe_between_rebuilds():
    space_map = FakeMap(full_room(), camera())
    service = SpaceService(None, None, None, None)  # type: ignore[arg-type]
    s = Session(space_map)  # type: ignore[arg-type]
    rebuild(service, s, space_map)
    first = s.frame.scale
    # The network's next pass comes out 3% bigger: same room, slightly different numbers.
    space_map.units = UNITS / 1.03
    rebuild(service, s, space_map)
    assert s.frame.scale == first


def test_fixed_cameras_cannot_be_given_a_height():
    service = SpaceService(None, None, None, None)  # type: ignore[arg-type]
    service._sessions["u"] = s = Session(FakeMap(full_room(), camera()))  # type: ignore[arg-type]
    s.environment = "demo"
    with pytest.raises(ValueError):
        service.set_camera_height("u", "cam-a", 1.2)
