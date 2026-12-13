"""Tables never stand in each other, and a chair's legs never go through a table's.

The case that started this: a detected (brown) table drawn half inside a scanned
(white) one, and a chair at a table's corner with a leg through the table's leg."""

import itertools
from types import SimpleNamespace

import numpy as np

from app.services.space.apart import LEG_INSET, TOUCH, corners, overlap
from app.services.space.layout import Layout, Slab, Wall, arrange
from tests.test_space_layout import track

CHAIR = [0.52, 0.92, 0.54]
TABLE = [1.2, 0.75, 0.8]


def footprint(s: Slab):
    """A returned scanned tabletop (room axes, heading 0) as a footprint."""
    (x, z), (w, d) = (s.lo + s.hi) / 2, s.hi - s.lo
    return corners(SimpleNamespace(position=np.array([x, 0.0, z]), size=np.array([w, s.height, d]), yaw=0.0))


def tables_overlap(out, slabs):
    shapes = [corners(t) for t in out if t.name == "table"] + [footprint(s) for s in slabs if not s.inferred]
    return max((overlap(a, b) for a, b in itertools.combinations(shapes, 2)), default=0.0)


def leg_spots(t, w, d, thick, inset):
    """Middles of the four legs as the browser draws them (models.ts `legs`)."""
    c, s = np.cos(t.yaw), np.sin(t.yaw)
    x0, z0 = w / 2 - thick / 2 - inset, d / 2 - thick / 2 - inset
    return [t.position[[0, 2]] + np.array([c * x + s * z, -s * x + c * z]) for x in (-x0, x0) for z in (-z0, z0)]


def table_legs(t):
    return leg_spots(t, t.size[0], t.size[2], 0.05, 0.02), 0.025  # radius at the top


def chair_legs(t):
    return leg_spots(t, t.size[0] * 0.9, t.size[2] * 0.88, 0.034, 0.01), 0.017


def test_backend_legs_are_where_the_model_draws_them():
    assert abs(LEG_INSET - (0.05 / 2 + 0.02)) < 1e-9


def test_a_detected_table_beside_a_scanned_one_is_moved_out_of_it():
    white = Slab(np.array([-0.6, -0.4]), np.array([0.6, 0.4]), 0.75)
    brown = track(1, "table", "furniture", [1.0, 0, 0], TABLE)  # 20 cm into the white one
    out, slabs = arrange([brown], Layout(heading=0.0, slabs=[white]))
    assert [t.id for t in out] == [1] and len(slabs) == 1
    assert tables_overlap(out, slabs) <= TOUCH


def test_a_table_that_only_fits_where_the_scan_has_a_tabletop_is_that_tabletop():
    counter = Slab(np.array([-1.5, -1.5]), np.array([1.5, 1.5]), 0.9)
    table = track(1, "table", "furniture", [1.75, 0, 1.75], [2.0, 0.9, 2.0])  # 75 cm in, both ways
    out, slabs = arrange([table], Layout(heading=0.0, slabs=[counter]))
    assert [t.id for t in out] == [1], "the detected table stays"
    assert tables_overlap(out, slabs) <= TOUCH


def test_two_detected_tables_are_pulled_apart_and_the_surer_one_stays():
    for fixed in (False, True):
        a = track(1, "table", "furniture", [0, 0, 0], TABLE, hits=30)
        b = track(2, "table", "furniture", [1.0, 0, 0.3], TABLE, hits=10)
        out, slabs = arrange([a, b], Layout(heading=0.0, fixed=fixed))
        assert sorted(t.id for t in out) == [1, 2], fixed
        assert tables_overlap(out, slabs) <= TOUCH, fixed
        assert np.allclose(out[0].position, [0, 0, 0])


def test_equally_sure_tables_do_not_take_turns_moving():
    layout, before = Layout(heading=0.0), None
    for i in range(8):
        hits = (10, 11) if i % 2 else (11, 10)  # which one is surer flips every round
        a = track(1, "table", "furniture", [0, 0, 0], TABLE, hits=hits[0])
        b = track(2, "table", "furniture", [1.0, 0, 0.3], TABLE, hits=hits[1])
        places = {t.id: t.position.copy() for t in arrange([a, b], layout)[0]}
        if before is not None:
            assert all(np.linalg.norm(places[k] - before[k]) < 1e-6 for k in places)
        before = places


def test_a_chair_at_a_tables_corner_keeps_its_legs_out_of_the_tables():
    for fixed in (False, True):
        for x, z in itertools.product(np.linspace(0.35, 0.8, 6), np.linspace(0.3, 0.75, 6)):
            table = track(1, "table", "furniture", [0, 0, 0], TABLE, hits=30)
            chair = track(2, "chair", "furniture", [x, 0, z], CHAIR)
            out, _ = arrange([table, chair], Layout(heading=0.0, fixed=fixed))
            t = next(o for o in out if o.name == "table")
            c = next((o for o in out if o.name == "chair"), None)
            assert c is not None, (x, z)
            (spots, r), (feet, q) = table_legs(t), chair_legs(c)
            closest = min(np.linalg.norm(a - b) for a in spots for b in feet)
            assert closest >= r + q, (fixed, x, z, closest)


def test_the_screenshot_two_tables_and_a_chair_between_them():
    for fixed in (False, True):
        white = Slab(np.array([-0.6, -0.4]), np.array([0.6, 0.4]), 0.75)
        brown = track(1, "table", "furniture", [1.0, 0, 0.1], TABLE)
        chair = track(2, "chair", "furniture", [1.5, 0, 0.6], CHAIR)
        out, slabs = arrange([brown, chair], Layout(heading=0.0, slabs=[white], fixed=fixed))
        assert tables_overlap(out, slabs) <= TOUCH, fixed
        t = next(o for o in out if o.name == "table")
        c = next(o for o in out if o.name == "chair")
        (spots, r), (feet, q) = table_legs(t), chair_legs(c)
        assert min(np.linalg.norm(a - b) for a in spots for b in feet) >= r + q, fixed


def test_what_stands_on_a_table_moved_aside_goes_with_it():
    for fixed in (False, True):
        a = track(1, "table", "furniture", [0, 0, 0], TABLE, hits=30)
        b = track(2, "table", "furniture", [1.0, 0, 0.3], TABLE, hits=10)
        mug = track(3, "cup", "item", [1.35, 0.75, 0.4], [0.09, 0.1, 0.09])  # on b's far half
        out, _ = arrange([a, b, mug], Layout(heading=0.0, fixed=fixed))
        moved = next(o for o in out if o.id == 2)
        cup = next(o for o in out if o.id == 3)
        assert not np.allclose(moved.position, [1.0, 0, 0.3]), "b had to move"
        assert np.allclose(cup.position[[0, 2]] - [1.35, 0.4], (moved.position - [1.0, 0, 0.3])[[0, 2]], atol=0.03), fixed
        assert cup.position[1] == 0.75, fixed


def test_a_table_moved_aside_stays_inside_the_walls():
    """Making room for a table near a wall pushes it along the room, not through the wall."""
    for fixed in (False, True):
        a = track(1, "table", "furniture", [1.4, 0, 0], TABLE, hits=30)
        b = track(2, "table", "furniture", [2.4, 0, 0.3], TABLE, hits=10)  # flush with the wall at x = 3
        room = Layout(heading=0.0, fixed=fixed, floor=(np.array([-1.0, -2.0]), np.array([3.0, 2.0])), walls=[Wall(0, 3.0, -2.0, 2.0)])
        out, slabs = arrange([a, b], room)
        assert sorted(t.id for t in out) == [1, 2], fixed
        assert tables_overlap(out, slabs) <= TOUCH, fixed
        for t in out:
            assert corners(t)[:, 0].max() <= 3.0 + 1e-6, (fixed, t.id, corners(t)[:, 0].max())
