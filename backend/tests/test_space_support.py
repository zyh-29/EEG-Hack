"""Nothing floats, the floor stays put, and small or hidden things aren't lost."""

import numpy as np
import pytest

from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject
from app.services.space.geometry import Similarity
from app.services.space.geometry_model import View
from app.services.space.layout import Layout, Slab, _over, arrange
from app.services.space.objects import FURNITURE, MEASURED, TYPICAL_SIZE, Sighting, Tracker
from app.services.space.space_service import add_small_things, closeup_window
from app.services.space.support import FloorMemory
from tests.test_space_layout import patch, room, scan, track


def floating(objects, slabs, layout):
    """Everything not standing on something that is drawn."""
    tops = [(t.position, t.size, t.yaw) for t in objects if t.name in ("table", "cabinet", "bookshelf")]
    for s in slabs:
        x, z = layout.to_space((s.lo + s.hi) / 2)
        tops.append((np.array([x, 0, z]), np.array([s.hi[0] - s.lo[0], s.height, s.hi[1] - s.lo[1]]), -(layout.heading or 0)))
    return [
        (t.name, t.on, t.position.round(2).tolist()) for t in objects
        if t.on not in ("wall", "hand", "bookshelf", "cabinet") and abs(t.position[1]) > 1e-6
        and not any(abs(p[1] + size[1] - t.position[1]) < 0.031 and _over(t.position, p, size, yaw) for p, size, yaw in tops)
    ]  # fmt: skip


@pytest.mark.parametrize("fixed", [False, True])
@pytest.mark.parametrize("seed", range(40))
def test_nothing_floats_in_any_room(seed, fixed):
    rng = np.random.default_rng(seed)
    layout = Layout(fixed=fixed)
    if seed % 4:
        layout.update(room(turn=rng.uniform(0, 3)))
    names = sorted({*TYPICAL_SIZE, *MEASURED, "person"})
    tracks = []
    for i in range(1, 25):
        name = str(rng.choice(names))
        kind = "person" if name == "person" else "furniture" if name in FURNITURE else "item"
        size = np.array(TYPICAL_SIZE.get(name, (0.9, 0.8, 0.6))) * rng.uniform(0.7, 1.4)
        tracks.append(track(i, name, kind, [rng.uniform(0, 5), rng.uniform(0, 2.5), rng.uniform(0, 4)], size, rng.uniform(0, 6)))
    objects, slabs = arrange(tracks, layout)
    assert not floating(objects, slabs, layout)
    assert all(t.on for t in objects)


def test_a_table_measured_in_mid_air_stands_on_the_floor_with_its_can():
    """The reported picture: tables hanging over the room, a can on one."""
    table = track(1, "table", "furniture", [0, 1.1, 0], [1.4, 0.74, 0.8])
    can = track(2, "soda can", "item", [0.2, 1.85, 0], [0.066, 0.122, 0.066])
    (table, can), _ = arrange([table, can], Layout())
    assert table.position[1] == 0 and table.size[1] <= 1.15
    assert can.position[1] == pytest.approx(table.size[1]) and can.on == "table"


def test_refining_the_floor_does_not_lift_furniture():
    tracker = Tracker()
    for name, size in (("table", (1.2, 0.74, 0.7)), ("chair", (0.5, 0.9, 0.5))):
        for k in range(3):
            tracker.update([Sighting(name, 0.8, np.zeros(3) + [3 * (name == "chair"), 0, 0], np.array(size), 0.0, 2.0, {"a"})], [], float(k))
    tracker.transform(Similarity(1.0, np.eye(3), np.array([0.0, 0.6, 0.0])))
    assert [t.position[1] for t in tracker.tracks] == [0.0, 0.0]
    assert {t.name: round(float(t.size[1]), 2) for t in tracker.tracks} == {"table": 1.34, "chair": 0.9}


def test_items_on_a_missed_desk_share_one_stand():
    keys = track(1, "keys", "item", [0, 0.74, 0], [0.08, 0.015, 0.06])
    mug = track(2, "mug", "item", [0.4, 0.70, 0], [0.11, 0.1, 0.085])
    far = track(3, "phone", "item", [3, 0.5, 0], [0.075, 0.01, 0.15])
    objects, stands = arrange([keys, mug, far], Layout())
    assert [(s.id, s.inferred) for s in stands] == [(-1, True), (-3, True)]
    assert objects[0].position[1] == objects[1].position[1] == pytest.approx(0.72)
    assert {t.on for t in objects} == {"surface"}


def test_a_scanned_ledge_holds_what_is_just_above_it():
    layout = Layout(heading=0.0)
    layout.update(scan(patch([0, 0, 0], [4, 0, 0], [0, 0, 4]), patch([1, 1.4, 1], [0.6, 0, 0], [0, 0, 0.25], step=0.05)))
    vase = track(1, "box", "item", [1.3, 1.55, 1.12], [0.1, 0.1, 0.1])
    (vase,), stands = arrange([vase], layout)
    assert vase.position[1] == pytest.approx(1.4, abs=0.02) and len(stands) == 1
    lost = track(2, "box", "item", [3, 1.9, 3], [0.1, 0.1, 0.1])  # nothing up there: a depth error
    assert arrange([lost], layout)[0][0].position[1] == 0


def test_things_in_a_hand_or_on_a_wall_stay_up():
    person = track(1, "person", "person", [0, 0, 0], [0.48, 1.75, 0.3])
    phone = track(2, "phone", "item", [0.2, 1.2, 0.1], [0.075, 0.01, 0.15])
    by = {t.id: t for t in arrange([person, phone], Layout())[0]}
    assert by[2].position[1] == 1.2 and by[2].on == "hand"
    layout = Layout()
    layout.update(room())
    wall = next(w for w in layout.walls if w.axis == 1)
    inward = np.sign((layout.floor[0] + layout.floor[1])[1] / 2 - wall.offset)
    for at_wall, height in ((True, 1.5), (False, 0.0)):
        x, z = layout.to_space(np.array([layout.floor[0][0] + 2.0, wall.offset + inward * (0.2 if at_wall else 2.2)]))
        cabinet = track(3, "cabinet", "furniture", [x, 1.5, z], [0.8, 0.6, 0.35])
        assert arrange([cabinet], layout)[0][0].position[1] == height


def test_one_bad_floor_estimate_moves_nothing_but_a_real_change_does():
    floor = FloorMemory()
    for x in (0.0, 0.01, -0.01):
        floor.settle(x)
    assert abs(floor.settle(0.75)) < 0.02  # a desk filled the picture once
    assert abs(floor.settle(0.0)) < 0.02
    for x in (-0.7, -0.71):  # the real floor came into view below
        level = floor.settle(x)
    assert level == pytest.approx(-0.705)


def view(depth):
    k = np.array([[100.0, 0, 50], [0, 100, 50], [0, 0, 1]])
    return View(None, np.full((100, 100), depth), None, k, np.diag([1.0, -1, -1, 1]) @ np.eye(4))


def test_someone_behind_furniture_is_remembered_but_someone_gone_is_not():
    for depth, kept in ((1.0, True), (5.0, False)):  # something nearer in the way / a clear view of the empty spot
        tracker = Tracker()
        person = lambda: Sighting("person", 0.9, np.array([0, -0.9, -3.0]), np.array([0.48, 1.8, 0.3]), 0.0, 3.0, {"a"})  # noqa: E731
        for now in (0.0, 0.3, 0.6):
            tracker.update([person()], [view(3.0)], now)
        for now in (1.0, 2.0, 3.0):
            tracker.update([], [view(depth)], now)
        assert bool(tracker.tracks) is kept
        assert not any(t.visible for t in tracker.tracks)
        tracker.update([], [view(depth)], 20.0)
        assert not tracker.tracks


def find(name, x, y, w, h, confidence=0.5):
    return DetectedObject(name=name, confidence=confidence, bounding_box=BoundingBox(x=x, y=y, width=w, height=h))


def test_the_closeup_adds_whole_small_things_only():
    first, second = closeup_window(720, 1280, 0), closeup_window(720, 1280, 1)
    assert first.width == 1 and first.y + first.height > second.y  # the halves overlap
    assert second.y + second.height == pytest.approx(1)
    full = [find("phone", 0.5, 0.3, 0.05, 0.05, 0.3), find("table", 0.1, 0.2, 0.8, 0.5)]
    close = [
        find("phone", 0.5, 0.3, 0.05, 0.05, 0.7),  # the same one, seen better
        find("keys", 0.2, 0.4, 0.03, 0.02),
        find("table", 0.1, 0.2, 0.8, 0.4),
        find("mug", 0.7, 0.55, 0.05, 0.05),  # cut off by the window's edge at 0.6
        find("bottle", 0.9, 0.2, 0.1, 0.2),  # at the picture's own edge: nothing more to see
    ]
    out = add_small_things(full, close, first)
    assert [(d.name, d.confidence) for d in out] == [("phone", 0.7), ("table", 0.5), ("keys", 0.5), ("bottle", 0.5)]
