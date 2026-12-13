"""Furniture keeps its heading: which camera looked doesn't turn it, its own shape does."""

import numpy as np

from app.services.space.geometry import Similarity
from app.services.space.objects import Sighting, Tracker, face_tables

SIZES = {"chair": (0.52, 0.92, 0.54), "table": (1.2, 0.75, 0.6), "couch": (2.0, 0.8, 0.9)}


def look(name, yaw, faced=False, at=(0.0, 0.0, 2.0), camera="a"):
    size = np.array(SIZES.get(name, (0.1, 0.1, 0.1)))
    return Sighting(name, 0.8, np.array(at, float), size, float(yaw), 2.0, {camera}, np.array([0.0, 0.0, 1.0]), faced=faced)


def rounds(tracker, sightings, now=0.0):
    for s in sightings:
        now += 0.5
        tracker.update([s], [], now)
    return now


def only(tracker):
    (t,) = tracker.tracks
    return t


def off(a, b, period=2 * np.pi):
    return abs((a - b + period / 2) % period - period / 2)


def test_a_chair_seen_by_two_cameras_on_opposite_sides_does_not_turn():
    t = Tracker()
    # Each camera's guess is "it faces me": 0 from one side, pi from the other.
    rounds(t, [look("chair", 0.0 if i % 2 == 0 else np.pi, camera="ab"[i % 2]) for i in range(20)])
    assert off(only(t).yaw, 0.0) < 1e-9


def test_a_chair_takes_its_tables_heading_at_once_and_keeps_it():
    t = Tracker()
    now = rounds(t, [look("chair", 0.0)])  # a camera's guess first
    rounds(t, [look("chair", np.pi, faced=True)] + [look("chair", 0.0) for _ in range(5)], now)
    assert off(only(t).yaw, np.pi) < 1e-9  # facing the table, front to front: not the same either way round


def test_face_tables_marks_the_chair_as_read_from_where_it_stands():
    table = look("table", 0.0, faced=True, at=(0.0, 0.0, 0.0))
    chair = look("chair", 1.0, at=(0.0, 0.0, 0.6))
    face_tables([table, chair])
    assert chair.faced and off(chair.yaw, np.pi) < 1e-6  # behind the far edge, facing back in


def test_a_table_turned_a_quarter_follows_after_three_readings_not_before():
    t = Tracker()
    now = rounds(t, [look("table", 0.0, faced=True)])
    now = rounds(t, [look("table", np.pi / 2, faced=True) for _ in range(2)], now)
    assert off(only(t).yaw, 0.0) < 1e-9
    rounds(t, [look("table", np.pi / 2, faced=True)], now)
    assert off(only(t).yaw, np.pi / 2) < 1e-9


def test_one_agreeing_reading_in_between_starts_the_count_over():
    t = Tracker()
    now = rounds(t, [look("table", 0.0, faced=True)])
    quarter = [look("table", np.pi / 2, faced=True) for _ in range(2)]
    rounds(t, [*quarter, look("table", 0.0, faced=True), *quarter], now)
    assert off(only(t).yaw, 0.0) < 0.01


def test_the_same_long_side_read_the_other_way_round_does_not_flip_it():
    t = Tracker()
    now = rounds(t, [look("couch", 0.3, faced=True)])
    rounds(t, [look("couch", 0.3 + np.pi, faced=True) for _ in range(10)], now)
    assert off(only(t).yaw, 0.3) < 1e-9


def test_un_faced_readings_of_a_table_are_ignored_but_the_first_faced_one_is_taken():
    t = Tracker()
    now = rounds(t, [look("table", 1.0)])  # too few points to read the long side
    now = rounds(t, [look("table", 2.0) for _ in range(5)], now)
    assert off(only(t).yaw, 1.0) < 1e-9
    rounds(t, [look("table", 0.0, faced=True)], now)
    assert off(only(t).yaw, 0.0) < 1e-9


def test_small_differences_converge_slowly():
    t = Tracker()
    now = rounds(t, [look("table", 0.0, faced=True)])
    small = np.radians(20)
    now = rounds(t, [look("table", small, faced=True)], now)
    assert 0 < only(t).yaw < 0.1 * small  # one reading barely moves it
    rounds(t, [look("table", small, faced=True) for _ in range(120)], now)
    assert off(only(t).yaw, small) < np.radians(1)


def test_items_still_follow_every_sighting():
    t = Tracker()
    now = rounds(t, [look("mug", 0.0)])
    rounds(t, [look("mug", 1.0)], now)
    assert abs(only(t).yaw - 0.15) < 1e-9
    b = Tracker()
    now = rounds(b, [look("book", 0.0)])
    rounds(b, [look("book", np.pi - 0.2)], now)  # a book half turned is the same book: -0.2 off
    assert abs(only(b).yaw + 0.03) < 1e-9


def test_a_frame_correction_turns_held_furniture_with_it():
    t = Tracker()
    rounds(t, [look("table", 0.0, faced=True)])
    quarter = np.array([[0.0, 0.0, 1.0], [0.0, 1.0, 0.0], [-1.0, 0.0, 0.0]])  # about y: +z goes to +x
    t.transform(Similarity(1.0, quarter, np.zeros(3)))
    assert off(only(t).yaw, np.pi / 2) < 1e-9
