"""One thing, one copy; and nothing stands inside anything else."""

import itertools

import numpy as np

from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject
from app.services.space.apart import corners, overlap
from app.services.space.layout import Layout, Slab, arrange
from app.services.space.objects import Tracker, clean_detections
from tests.test_space_landmarks import feed, seen
from tests.test_space_layout import track


def shown(t: Tracker, name: str):
    return [x for x in t.tracks if x.name == name and x.established]


def test_an_item_found_elsewhere_moved_there_and_is_not_a_second_one():
    t = Tracker()
    now = feed(t, [[seen("phone", [0, 0.8, 0])] for _ in range(10)])
    known = t.tracks[0].id
    feed(t, [[seen("phone", [2.0, 0.8, 1.0])] for _ in range(6)], now)
    (phone,) = shown(t, "phone")
    assert phone.id == known and abs(phone.center[0] - 2.0) < 0.05


def test_two_seen_together_stay_two_but_never_become_three():
    t = Tracker()
    pair = [seen("phone", [0, 0.8, 0]), seen("phone", [0.5, 0.8, 0])]
    now = feed(t, [pair for _ in range(8)])
    assert len(shown(t, "phone")) == 2
    feed(t, [[seen("phone", [2.5, 0.8, 1.0])] for _ in range(6)], now)
    assert len(shown(t, "phone")) == 2


def test_common_things_are_one_per_place():
    t = Tracker()
    now = feed(t, [[seen("mug", [0, 0.8, 0])] for _ in range(6)])
    now = feed(t, [[seen("mug", [0.6, 0.8, 0])] for _ in range(6)], now)  # the same desk: moved
    assert len(shown(t, "mug")) == 1 and abs(shown(t, "mug")[0].center[0] - 0.6) < 0.05
    feed(t, [[seen("mug", [3.0, 0.8, 0])] for _ in range(6)], now)  # another desk: another mug
    assert len(shown(t, "mug")) == 2


def test_a_passing_wrong_guess_does_not_take_the_things_place():
    t = Tracker()
    now = feed(t, [[seen("phone", [0, 0.8, 0], confidence=0.9)] for _ in range(10)])
    feed(t, [[seen("phone", [2.0, 0.8, 1.0], confidence=0.3)] for _ in range(12)], now)
    (phone,) = shown(t, "phone")
    assert abs(phone.center[0]) < 0.05


def test_chairs_across_the_room_are_different_chairs():
    size, t = (0.52, 0.92, 0.54), Tracker()
    now = feed(t, [[seen("chair", [0, 0.46, 0], size=size)] for _ in range(6)])
    now = feed(t, [[seen("chair", [2.5, 0.46, 0], size=size)] for _ in range(6)], now)
    assert len(shown(t, "chair")) == 2
    feed(t, [[seen("chair", [0.7, 0.46, 0], size=size)] for _ in range(6)], now)  # the first one, after drift
    assert len(shown(t, "chair")) == 2


def test_one_person_in_parts_and_a_laptops_screen_are_found_once():
    def det(name, conf, x, y, w, h):
        return DetectedObject(name=name, confidence=conf, bounding_box=BoundingBox(x=x, y=y, width=w, height=h))

    kept = clean_detections([
        det("person", 0.9, 0.1, 0.1, 0.3, 0.8), det("person", 0.5, 0.15, 0.5, 0.2, 0.38), det("person", 0.8, 0.6, 0.1, 0.3, 0.8),
        det("laptop", 0.9, 0.42, 0.4, 0.15, 0.2), det("monitor", 0.5, 0.43, 0.4, 0.13, 0.12),
    ])  # fmt: skip
    assert sorted(d.name for d in kept) == ["laptop", "person", "person"]


def crowd():
    return [
        track(1, "table", "furniture", [0, 0, 0], [1.2, 0.75, 0.8]),
        track(2, "chair", "furniture", [0.1, 0, 0.5], [0.52, 0.92, 0.54], hits=30),
        track(3, "chair", "furniture", [0.3, 0, 0.6], [0.52, 0.92, 0.54], hits=20),
        track(4, "couch", "furniture", [1.6, 0, 0.4], [1.8, 0.8, 0.85], hits=25),
        track(5, "chair", "furniture", [1.2, 0, 0.2], [0.52, 0.92, 0.54], hits=9),
        track(6, "cabinet", "furniture", [2.0, 0, 0.5], [0.5, 1.0, 0.4], hits=12),
        track(7, "laptop", "item", [0.0, 0.75, 0.0], [0.33, 0.22, 0.24], hits=30),
        track(8, "book", "item", [0.1, 0.75, 0.05], [0.18, 0.03, 0.25], hits=20),
        track(9, "book", "item", [0.12, 0.75, 0.08], [0.18, 0.03, 0.25], hits=10),
        track(10, "mug", "item", [0.05, 0.75, -0.1], [0.11, 0.1, 0.085], hits=15),
        track(11, "monitor", "furniture", [0.05, 0.75, -0.2], [0.58, 0.44, 0.18], hits=15),
    ]


def test_nothing_shares_a_place():
    out, _ = arrange(crowd(), Layout())
    floor = [t for t in out if t.name in {"chair", "couch", "cabinet"}]
    desk = [t for t in out if t.name in {"laptop", "book", "mug", "monitor"}]
    assert {t.id for t in floor} >= {2, 4} and {t.id for t in desk} >= {7, 8, 10, 11}
    for group in (floor, desk):
        for a, b in itertools.combinations(group, 2):
            assert overlap(corners(a), corners(b)) <= 0.016, (a.name, b.name)
    table = out[0]
    for t in desk:  # and nothing hangs over the edge
        assert np.all(np.abs(corners(t)) <= table.size[[0, 2]] / 2 + 0.01) and t.position[1] == 0.75, t.name


def test_what_was_moved_aside_stays_put_between_updates():
    layout, rng, before = Layout(), np.random.default_rng(1), None
    for _ in range(12):
        things = crowd()
        for t in things:
            if t.name != "table":
                t.position[[0, 2]] += rng.normal(0, 0.003, 2)
        places = {t.id: t.position.copy() for t in arrange(things, layout)[0]}
        if before is not None:
            assert places.keys() == before.keys()
            assert max(np.linalg.norm(places[i] - before[i]) for i in places) < 0.05
        before = places


def test_two_people_in_one_spot_are_one_person():
    def person(i, x, hits):
        return track(i, "person", "person", [x, 0, 0], [0.48, 1.75, 0.3], hits=hits)

    assert [t.id for t in arrange([person(1, 0, 30), person(2, 0.2, 5)], Layout())[0]] == [1]
    a, b = arrange([person(1, 0, 30), person(2, 0.45, 5)], Layout())[0]
    assert abs(b.position[0] - a.position[0]) >= 0.5 - 1e-6


def test_a_chairs_seat_is_not_a_table_but_a_desk_stays_one():
    seat = Slab(np.array([-0.25, -0.25]), np.array([0.3, 0.3]), 0.52)
    desk = Slab(np.array([1.0, -0.4]), np.array([2.4, 0.4]), 0.75)
    chairs = [track(1, "chair", "furniture", [0, 0, 0], [0.52, 0.92, 0.54]), track(2, "chair", "furniture", [1.7, 0, 0.5], [0.52, 0.92, 0.54])]
    out, tables = arrange(chairs, Layout(heading=0.0, slabs=[seat, desk]))
    assert len(out) == 2 and [s.height for s in tables] == [0.75]


def test_fixed_cameras_keep_as_many_chairs_as_they_see_at_once():
    """The fixed rig watches the room continuously: a chair found again two metres
    off after drift is the same chair, and its old copy goes."""
    size, t = (0.52, 0.92, 0.54), Tracker(fixed=True)
    pair = [seen("chair", [0, 0.46, 0], size=size), seen("chair", [1.0, 0.46, 0], size=size)]
    now = feed(t, [pair for _ in range(8)])
    assert len(shown(t, "chair")) == 2
    # Drift: the same two chairs turn up 2.5 m along, the old copies aren't seen again.
    moved = [seen("chair", [2.5, 0.46, 0], size=size), seen("chair", [3.5, 0.46, 0], size=size)]
    now = feed(t, [moved for _ in range(8)], now)
    chairs = shown(t, "chair")
    assert len(chairs) == 2 and all(c.position[0] > 2 for c in chairs)
    # Never more than were seen at once; ones in view now always stay.
    feed(t, [[*moved, seen("chair", [6.0, 0.46, 0], size=size)] for _ in range(1)], now)
    assert len(shown(t, "chair")) <= 3


def test_handheld_still_keeps_chairs_seen_one_at_a_time():
    size, t = (0.52, 0.92, 0.54), Tracker()
    now = feed(t, [[seen("chair", [0, 0.46, 0], size=size)] for _ in range(6)])
    feed(t, [[seen("chair", [2.5, 0.46, 0], size=size)] for _ in range(6)], now)
    assert len(shown(t, "chair")) == 2
