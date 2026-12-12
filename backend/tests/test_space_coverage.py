"""Which directions of a room have been scanned."""

import numpy as np

from app.services.space.coverage import SECTORS, biggest_gap, measure
from app.services.space.layout import Layout
from tests.test_space_layout import patch, scan


def full_room(turn=0.0):
    """A 5 x 4 m room, floor and all four walls scanned."""
    return scan(
        patch([0, 0, 0], [5, 0, 0], [0, 0, 4]),
        patch([0, 0, 0], [5, 0, 0], [0, 2.4, 0]),
        patch([0, 0, 4], [5, 0, 0], [0, 2.4, 0]),
        patch([0, 0, 0], [0, 0, 4], [0, 2.4, 0]),
        patch([5, 0, 0], [0, 0, 4], [0, 2.4, 0]),
        turn=turn,
    )


def front_half_parts():
    """A camera at z = 2.6 that only ever looked toward -z: the floor in front
    of it, the wall it faced and the start of the side walls."""
    return [
        patch([0, 0, 0], [5, 0, 0], [0, 0, 1.8]),
        patch([0, 0, 0], [5, 0, 0], [0, 2.4, 0]),
        patch([0, 0, 0], [0, 0, 1.6], [0, 2.4, 0]),
        patch([5, 0, 0], [0, 0, 1.6], [0, 2.4, 0]),
    ]


def turned(points, turn):
    c, s = np.cos(turn), np.sin(turn)
    return np.asarray(points, float) @ np.array([[c, 0, -s], [0, 1, 0], [s, 0, c]])


def measured(surface, cameras):
    layout = Layout()
    layout.update(surface)
    return measure(surface, np.asarray(cameras, float), layout)


def test_whole_room_scanned_from_the_middle_at_any_heading():
    for turn in (0.0, 0.5, 2.0):
        c = measured(full_room(turn), turned([[2.5, 1.2, 2.0]], turn))
        assert c.seen.all(), (turn, c.seen)
        assert c.scanned == 1.0
        assert c.biggest_gap() is None
        assert np.allclose(c.center, turned([[2.5, 0, 2.0]], turn)[0, [0, 2]], atol=0.3)
        assert c.reach.min() > 1.5 and c.reach.max() < 3.5


def test_side_behind_the_camera_is_the_gap():
    c = measured(scan(*front_half_parts()), [[2.5, 1.2, 2.6]])
    assert 0.3 < c.scanned < 0.8
    bearing, width = c.biggest_gap()
    # Behind the camera is +z, a bearing of 90 degrees.
    assert abs(np.degrees(bearing) - 90) < 360 / SECTORS
    assert width >= 3
    ahead = int(np.degrees(3 * np.pi / 2) / (360 / SECTORS))  # -z
    assert c.seen[ahead]


def test_a_few_stray_specks_do_not_count():
    speck = patch([2.4, 1.0, 3.9], [0.1, 0, 0], [0, 0.1, 0])  # 1 dm2 behind the camera
    c = measured(scan(*front_half_parts(), speck), [[2.5, 1.2, 2.6]])
    assert abs(np.degrees(c.biggest_gap()[0]) - 90) < 360 / SECTORS


def test_nothing_to_measure():
    empty = scan(patch([0, 0, 0], [0.05, 0, 0], [0, 0, 0.05]))
    assert measure(empty, np.zeros((0, 3)), Layout()) is None


def test_biggest_gap_wraps_around():
    seen = np.ones(16, bool)
    seen[[15, 0, 1]] = False
    seen[8] = False
    bearing, width = biggest_gap(seen)
    assert width == 3
    assert abs(bearing - 0.5 * 2 * np.pi / 16) < 1e-9
    assert biggest_gap(np.ones(16, bool)) is None
    assert biggest_gap(np.zeros(16, bool)) == (0.0, 16)


class FakeMap:
    def __init__(self, surface, poses):
        self._surface, self._poses = surface, poses

    def surface(self):
        return self._surface

    def camera_poses(self):
        return self._poses


def test_service_computes_coverage_with_the_map_and_forgets_it_on_restart():
    from app.services.space.space_service import Session, SpaceService

    pose = np.eye(4)
    pose[:3, :3] = np.diag([1.0, -1.0, -1.0])  # level, looking along -z
    pose[:3, 3] = [2.5, 1.2, 2.0]
    space_map = FakeMap(full_room(), [pose])
    service = SpaceService(None, None, None, None)  # type: ignore[arg-type]
    s = Session(space_map)  # type: ignore[arg-type]
    service._rebuild(s, space_map, s.tracker, s.layout)  # type: ignore[arg-type]
    assert s.coverage is not None
    assert s.coverage.scanned == 1.0 and s.coverage.gap_bearing is None
    assert len(s.coverage.seen) == len(s.coverage.reach) == SECTORS
    service._restart(s)
    assert s.coverage is None
