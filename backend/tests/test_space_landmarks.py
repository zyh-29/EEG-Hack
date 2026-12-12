"""Things as landmarks: one place, refined by every sighting (a Kalman filter that
assumes they stay put), with a gate that decides which sightings belong to them."""

import numpy as np

from app.services.space.objects import Sighting, Tracker


def seen(name, at, distance=1.0, confidence=0.8, ray=(0.0, 0.0, -1.0), size=(0.1, 0.1, 0.1)):
    size = np.array(size)
    position = np.array(at, float) - [0, size[1] / 2, 0]
    return Sighting(name, confidence, position, size, 0.0, distance, {"a"}, np.array(ray, float))


def feed(tracker, rounds, now=0.0, dt=0.5):
    for sightings in rounds:
        now += dt
        tracker.update(sightings, [], now)
    return now


def test_many_noisy_sightings_settle_on_the_true_place():
    rng, t = np.random.default_rng(4), Tracker()
    truth = np.array([0.3, 0.8, -1.2])
    feed(t, [[seen("mug", truth + rng.normal(0, [0.03, 0.03, 0.08]))] for _ in range(40)])
    (mug,) = t.tracks
    assert np.linalg.norm(mug.center - truth) < 0.04
    assert np.trace(mug.spread) < 0.2 * np.trace(seen("mug", truth).spread)  # and it knows it is sure


def test_a_close_look_counts_more_than_a_far_one():
    t = Tracker()
    feed(t, [[seen("mug", [0, 0.8, 0], distance=4.0)], [seen("mug", [0.12, 0.8, 0], distance=0.6)]])
    assert t.tracks[0].center[0] > 0.08


def test_depth_is_trusted_less_than_direction():
    """Once a mug's place is known, the same 25 cm is noise along the line of sight
    and another mug sideways."""
    near, aside = Tracker(), Tracker()
    known = [[seen("mug", [0, 0.8, 0])]] * 6
    feed(near, [*known, [seen("mug", [0, 0.8, 0.25])]])
    feed(aside, [*known, [seen("mug", [0.25, 0.8, 0])]])
    assert len(near.tracks) == 1 and len(aside.tracks) == 2


def test_an_item_put_somewhere_else_is_found_there():
    """The whole point of the app: being sure of a place must not hold it there."""
    t = Tracker()
    now = feed(t, [[seen("keys", [0, 0.8, 0])] for _ in range(60)])
    now = feed(t, [[seen("keys", [0.12, 0.8, 0])] for _ in range(8)], now)  # nudged aside
    assert len(t.tracks) == 1 and abs(t.tracks[0].center[0] - 0.12) < 0.04
    feed(t, [[seen("keys", [1.0, 0.8, 0])] for _ in range(3)], now)  # carried away
    newest = max(t.tracks, key=lambda x: x.last_seen)
    assert abs(newest.center[0] - 1.0) < 0.05 and newest.confirmed


def test_lost_and_found_is_one_thing_but_two_at_once_are_two():
    t = Tracker()
    now = feed(t, [[seen("mug", [0, 0.8, 0])] for _ in range(5)])
    first = t.tracks[0].id
    now = feed(t, [[]] * 4, now)
    feed(t, [[seen("mug", [0.07, 0.8, 0.1])] for _ in range(4)], now)
    assert [x.id for x in t.tracks] == [first]

    two = Tracker()
    feed(two, [[seen("mug", [0, 0.8, 0]), seen("mug", [0.13, 0.8, 0])] for _ in range(6)])
    assert len(two.tracks) == 2
