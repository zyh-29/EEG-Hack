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


# --- several measured cameras, and the guess when nothing is measured ------------------
class Rig(FakeMap):
    """Several placed cameras; the room's floor faces up, as a scanned floor does."""

    def __init__(self, cameras: dict[str, np.ndarray], units: float = UNITS):
        room = full_room()
        super().__init__(Surface(room.vertices, room.colors, room.triangles[:, ::-1]), next(iter(cameras.values())), units)
        self.cameras = cameras
        self.placements = {d: SimpleNamespace(view=SimpleNamespace(c2w=self._scaled(c))) for d, c in cameras.items()}
        self.keyframes = [SimpleNamespace(device_id=d, view=SimpleNamespace(c2w=self._scaled(c))) for d, c in cameras.items()]

    def _scaled(self, pose):
        pose = pose.copy()
        pose[:3, 3] /= self.units
        return pose

    def camera_poses(self):
        return [self._scaled(c) for c in self.cameras.values()]


def fresh(space_map):
    service = SpaceService(None, None, None, None)  # type: ignore[arg-type]
    service._sessions["u"] = s = Session(space_map)  # type: ignore[arg-type]
    return service, s


def test_without_measurements_phones_are_guessed_at_a_typical_height():
    # A phone on a stand 1.3 m up, looking across the room: the old guess (the
    # scene 1.6 m away) made the room much too small.
    space_map = Rig({"cam-a": camera(height=1.3)})
    service, s = fresh(space_map)
    rebuild(service, s, space_map)
    assert s.scale_kind == "assumed"
    assert s.frame.scale == pytest.approx(UNITS, rel=0.05)
    distance_guess = 1.6 / float(np.median(np.linalg.norm(
        space_map.surface().vertices - space_map.camera_poses()[0][:3, 3], axis=1)))
    assert abs(distance_guess / UNITS - 1) > 0.2


def test_several_measured_heights_take_the_median():
    space_map = Rig({"a": camera(height=1.2), "b": camera(height=1.0), "c": camera(height=1.5)})
    service, s = fresh(space_map)
    service.set_camera_height("u", "a", 1.2)
    service.set_camera_height("u", "b", 1.0)
    service.set_camera_height("u", "c", 3.0)  # a typo: 3.0 for 1.5
    rebuild(service, s, space_map)
    assert s.scale_kind == "measured"
    assert s.frame.scale == pytest.approx(UNITS, rel=0.03)  # the typo is outvoted
    assert s.camera_heights == {"a": 1.2, "b": 1.0, "c": 3.0}


def test_forgetting_heights_one_by_one_or_all():
    space_map = Rig({"a": camera(), "b": camera(height=1.0)})
    service, s = fresh(space_map)
    service.set_camera_height("u", "a", 1.2)
    service.set_camera_height("u", "b", 1.0)
    service.set_camera_height("u", "a", None)
    assert s.camera_heights == {"b": 1.0}
    service.set_camera_height("u", None, None)
    assert s.camera_heights == {} and s.scale_kind != "measured"


# --- floor corrections keep what was found; tables are looked for a little wider ----
def track(name, position, size, kind="item"):
    from app.services.space.objects import Track

    return Track(0, name, kind, np.array(position, float), np.array(size, float), 0.0, .9, {"cam-a"}, 0.0, 0.0)


def test_finding_the_real_floor_keeps_the_objects_and_moves_them():
    from app.services.space.space_service import TABLE_HEIGHT

    space_map = Rig({"cam-a": camera(height=1.3)})
    service, s = fresh(space_map)
    rebuild(service, s, space_map)
    # Cameras that see only a desk took its top for the floor: the "table" is flat on
    # the ground and a mug sits on the ground.
    table = track("table", [0, 0, 0], [1.2, .02, .6], "furniture")
    mug = track("cup", [.1, .02, 0], [.08, .1, .08])
    s.tracker.tracks = [table, mug]
    from app.services.space.objects import Sighting

    flat = Sighting("table", .9, np.zeros(3), np.array([1.2, .02, .6]), 0.0, 2.0, {"cam-a"})
    for _ in range(3):
        service._check_floor(s, [[flat]])
    assert s.above_floor == TABLE_HEIGHT
    assert s.tracker.tracks == [table, mug]  # not cleared
    rebuild(service, s, space_map)
    # (The test room's lowest surface really is its floor, so the guessed scale moves
    # a little too; what matters is where things stand relative to each other.)
    assert table.position[1] == 0.0 and table.size[1] > .6  # the desk stands on the real floor
    assert mug.position[1] == pytest.approx(table.size[1], abs=.05)  # and the mug is on the desk


def level_patch(y, size=(1.0, .6), step=.05):
    xs, zs = np.meshgrid(np.arange(0, size[0], step), np.arange(0, size[1], step))
    xz = np.c_[xs.ravel(), zs.ravel()]
    return xz, np.full(len(xz), y), np.full(len(xz), step * step)


def test_a_guessed_size_looks_for_tables_a_little_wider():
    from app.services.space.layout import GUESSED_TABLE_HEIGHTS, TABLE_HEIGHTS, find_slabs

    xz, y, areas = level_patch(1.12)  # a 0.95 m counter, with the size guessed 18% too big
    assert find_slabs(xz, y, areas) == []
    assert find_slabs(xz, y, areas, heights=GUESSED_TABLE_HEIGHTS["assumed"])
    assert GUESSED_TABLE_HEIGHTS["objects"][0] > GUESSED_TABLE_HEIGHTS["assumed"][0] >= .4 > TABLE_HEIGHTS[0] - .15


def test_the_table_window_follows_where_the_size_comes_from():
    from app.services.space.layout import GUESSED_TABLE_HEIGHTS, TABLE_HEIGHTS

    space_map = Rig({"cam-a": camera(height=1.3)})
    service, s = fresh(space_map)
    rebuild(service, s, space_map)
    assert s.layout.table_heights == GUESSED_TABLE_HEIGHTS["assumed"]
    service.set_camera_height("u", "cam-a", 1.3)
    rebuild(service, s, space_map)
    assert s.scale_kind == "measured" and s.layout.table_heights == TABLE_HEIGHTS


# --- the size from known objects ------------------------------------------------------
def test_an_object_always_in_view_does_not_outvote_the_rest():
    from app.services.space.geometry import scale_from_sizes

    # A big 17-inch laptop (reads 25% small) seen 150 times; a mug, a keyboard and a
    # bottle, each a handful of times, all measured at half size (true scale 2.0).
    # Counted vote by vote, the laptop decided it: 2.5.
    seen = [("laptop", 0.33 * 1.07 / 2.5, .9)] * 150
    seen += [("mug", .06 * 1.07, .8)] * 4 + [("keyboard", .2 * 1.07, .8)] * 5 + [("water bottle", .115 * 1.07, .7)] * 3
    scale, used = scale_from_sizes(seen)
    assert scale == pytest.approx(2.0, rel=.05)
    assert used == 162


def test_a_kind_far_off_the_others_is_left_out():
    from app.services.space.geometry import scale_from_sizes

    # A box labelled "monitor", read as 4x too small, seen a lot.
    seen = [("monitor", .58 * 1.07 / 8, .9)] * 20 + [("mug", .06 * 1.07, .8)] * 3 + [("keyboard", .2 * 1.07, .8)] * 3
    seen += [("laptop", .165 * 1.07, .8)] * 3
    assert scale_from_sizes(seen)[0] == pytest.approx(2.0, rel=.02)


def test_two_kinds_of_objects_are_both_kept():
    from app.services.space.geometry import scale_from_sizes

    scale, used = scale_from_sizes([("mug", .06 * 1.07, .9)] * 3 + [("laptop", .165 * 1.07, .9)] * 3)
    assert scale == pytest.approx(2.0, rel=.02) and used == 6


def test_a_guessed_size_finds_a_wall_that_reads_a_little_short():
    from app.services.space.layout import GUESSED_WALL_TOPS, find_walls

    # A 2.6 m wall, 3 m long, with the size guessed 50% too small: it reads 1.3 m high.
    z, y = np.meshgrid(np.arange(0, 3, .05), np.arange(0, 1.3, .05))
    xz = np.c_[np.full(z.size, 2.0), z.ravel()]
    n = np.tile([1.0, 0.0], (z.size, 1))
    areas = np.full(z.size, .05 * .05)
    assert find_walls(xz, y.ravel(), n, areas) == []
    assert len(find_walls(xz, y.ravel(), n, areas, GUESSED_WALL_TOPS["assumed"])) == 1


def test_the_wall_height_follows_where_the_size_comes_from():
    from app.services.space.layout import GUESSED_WALL_TOPS, MIN_WALL_TOP

    space_map = Rig({"cam-a": camera(height=1.3)})
    service, s = fresh(space_map)
    rebuild(service, s, space_map)
    assert s.layout.wall_top == GUESSED_WALL_TOPS["assumed"]
    service.set_camera_height("u", "cam-a", 1.3)
    rebuild(service, s, space_map)
    assert s.layout.wall_top == MIN_WALL_TOP


# --- why a camera isn't placed ---------------------------------------------------------
def picture(kind):
    from PIL import Image

    rng = np.random.default_rng(1)
    if kind == "dark":
        pixels = rng.integers(0, 30, (720, 1280))
    elif kind == "blurry":
        pixels = np.full((720, 1280), 128) + np.linspace(0, 40, 1280)[None, :]
    else:  # an ordinary room: edges and texture
        pixels = rng.integers(0, 256, (720, 1280))
    return Image.fromarray(pixels.astype(np.uint8)).convert("RGB")


def test_unplaced_cameras_are_told_what_to_fix():
    from app.services.space.handheld_frame import unplaced_hint

    assert "dark" in unplaced_hint(picture("dark"), None, .12, 2)
    assert "blurry" in unplaced_hint(picture("blurry"), None, .12, 2)
    assert "shares more" in unplaced_hint(picture("room"), .3, .12, 2)
    assert "other cameras" in unplaced_hint(picture("room"), .05, .12, 2)
    assert "already in the model" in unplaced_hint(picture("room"), None, .12, 0)
