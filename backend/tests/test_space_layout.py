"""The tidy room read out of a rough scan."""

import numpy as np

from app.services.space.layout import Layout, arrange, best_rectangle
from app.services.space.mapper import Surface
from app.services.space.objects import Track


def patch(origin, u, v, step=0.1, noise=0.0, seed=0):
    """A triangulated rectangle spanned by u and v."""
    origin, u, v = (np.array(x, float) for x in (origin, u, v))
    nu, nv = (max(2, round(np.linalg.norm(x) / step) + 1) for x in (u, v))
    a, b = np.meshgrid(np.linspace(0, 1, nu), np.linspace(0, 1, nv), indexing="ij")
    pts = origin + a[..., None] * u + b[..., None] * v
    pts = pts + np.random.default_rng(seed).normal(0, noise, pts.shape)
    i = np.arange(nu * nv).reshape(nu, nv)
    p, q, r, s = i[:-1, :-1].ravel(), i[1:, :-1].ravel(), i[:-1, 1:].ravel(), i[1:, 1:].ravel()
    return pts.reshape(-1, 3), np.concatenate([np.stack([p, q, r], 1), np.stack([q, s, r], 1)])


def scan(*patches, turn=0.0):
    c, s = np.cos(turn), np.sin(turn)
    verts, tris, n = [], [], 0
    for p, t in patches:
        verts.append(p @ np.array([[c, 0, -s], [0, 1, 0], [s, 0, c]]))
        tris.append(t + n)
        n += len(p)
    v = np.concatenate(verts)
    return Surface(v, np.zeros((len(v), 3), np.uint8), np.concatenate(tris))


def room(turn=0.0, noise=0.004):
    return scan(
        patch([0, 0, 0], [5, 0, 0], [0, 0, 4], noise=noise),
        patch([0, 0, 0], [5, 0, 0], [0, 2.4, 0], noise=noise),
        patch([0, 0, 0.3], [5, 0, 0], [0, 2.4, 0], noise=noise),  # the same wall, seen twice
        patch([0, 0, 0.5], [0, 0, 3.5], [0, 2.4, 0], noise=noise),
        patch([1.5, 0.74, 1.5], [1.6, 0, 0], [0, 0, 0.8], noise=noise),
        turn=turn,
    )


def track(i, name, kind, position, size, yaw=0.0, **more):
    values = {"confidence": 0.8, "cameras": set(), "first_seen": 0, "last_seen": 0, "hits": 10, **more}
    return Track(i, name, kind, np.array(position, float), np.array(size, float), yaw, **values)


def test_room_at_any_heading_becomes_two_walls_and_a_table():
    for turn in (0.0, 0.4, 1.2, 2.5):
        layout = Layout()
        layout.update(room(turn))
        assert len(layout.walls) == 2
        assert len(layout.slabs) == 1
        size = np.sort(layout.slabs[0].hi - layout.slabs[0].lo)
        assert np.allclose(size, [0.8, 1.6], atol=0.25)
        assert abs(layout.slabs[0].height - 0.74) < 0.03
        a, b = layout.walls
        assert a.axis != b.axis
        assert any(abs(a.offset - end) < 1e-6 for end in (b.lo, b.hi))  # a closed corner


def test_room_axes_round_trip():
    layout = Layout(heading=0.7)
    p = np.array([[1.0, 2.0], [-3.0, 0.5]])
    assert np.allclose(layout.to_space(layout.to_room(p)), p)


def test_walls_keep_their_identity_and_survive_a_bad_scan():
    layout = Layout()
    layout.update(room())
    ids = {w.id for w in layout.walls}
    layout.update(room(noise=0.008))
    assert {w.id for w in layout.walls} == ids
    layout.update(scan(patch([0, 0, 0], [5, 0, 0], [0, 0, 4])))  # the walls weren't seen once
    assert {w.id for w in layout.walls} == ids
    for _ in range(4):
        layout.update(scan(patch([0, 0, 0], [5, 0, 0], [0, 0, 4])))
    assert not layout.walls


def test_empty_scan_is_harmless():
    layout = Layout()
    layout.update(Surface(np.zeros((0, 3)), np.zeros((0, 3), np.uint8), np.zeros((0, 3), int)))
    objects, tables = arrange([track(1, "mug", "item", [0, 0.8, 0], [0.1, 0.1, 0.1])], layout)
    assert len(objects) == 1 and [t.inferred for t in tables] == [True]  # only the stand under the mug


def test_best_rectangle():
    worth = np.full((8, 9), -1.5)
    worth[2:6, 3:8] = 1.0
    a, b, score = best_rectangle(worth)
    assert a.tolist() == [2, 3] and b.tolist() == [5, 7] and score == 20


def test_things_stand_on_what_is_below_them():
    layout = Layout()
    layout.update(room())
    mug = track(1, "mug", "item", [2.2, 0.84, 1.9], [0.1, 0.1, 0.1])
    bag = track(2, "backpack", "item", [4.2, 0.12, 3], [0.3, 0.5, 0.2])
    chair = track(3, "chair", "furniture", [2.2, -0.15, 2.2], [0.45, 0.85, 0.5])
    (a, b, c), tables = arrange([mug, bag, chair], layout)
    assert len(tables) == 1
    assert abs(a.position[1] - tables[0].height) < 1e-6
    assert b.position[1] == 0 and c.position[1] == 0
    assert c.position[2] > 2.25  # moved out of the tabletop to its edge
    assert mug.position[1] == 0.84  # the tracker's own data is untouched


def test_a_detected_table_takes_its_outline_from_the_scan():
    layout = Layout()
    layout.update(room())
    seen = [track(i, "table", "furniture", [2.0 + i * 0.1, 0, 1.9], [0.6, 0.6, 0.5]) for i in (1, 2)]
    objects, tables = arrange(seen, layout)
    assert len(objects) == 1 and not tables
    assert np.allclose(np.sort(objects[0].size[[0, 2]]), [0.8, 1.6], atol=0.25)


def test_ghost_copies_are_hidden_but_real_neighbors_stay():
    def mouse(i, x, visible):
        return track(i, "computer mouse", "item", [x, 0.7, 0], [0.06, 0.04, 0.1], visible=visible)

    assert [t.id for t in arrange([mouse(1, 0, False), mouse(2, 0.2, True)], Layout())[0]] == [2]
    assert len(arrange([mouse(1, 0, True), mouse(2, 0.2, True)], Layout())[0]) == 2
    assert len(arrange([mouse(1, 0, False), mouse(2, 2.0, True)], Layout())[0]) == 2


def test_overlapping_tables_become_one_and_nothing_sinks_into_it():
    big = track(1, "table", "furniture", [0, 0, 0], [1.6, 0.74, 0.8])
    small = track(2, "table", "furniture", [0.3, 0, 0.1], [0.6, 0.7, 0.5])
    keyboard = track(3, "keyboard", "item", [0.2, 0.4, 0], [0.4, 0.03, 0.14])
    bag = track(4, "backpack", "item", [0.5, 0.05, 0], [0.3, 0.45, 0.2])
    objects, _ = arrange([big, small, keyboard, bag], Layout())
    assert [t.id for t in objects] == [1, 3, 4]
    assert objects[1].position[1] == 0.74
    assert objects[2].position[1] == 0


def test_a_fresh_map_is_given_up_sooner_than_a_big_one():
    from app.services.space.space_service import restart_after

    assert restart_after(1) == 4 and restart_after(4) < 20
    assert restart_after(5) == restart_after(60) == 600  # never throw away a scanned room quickly


def test_two_tables_keep_their_identity_between_scans():
    two = scan(
        patch([0, 0, 0], [5, 0, 0], [0, 0, 4]),
        patch([0, 0, 0], [5, 0, 0], [0, 2.4, 0]),
        patch([0.5, 0.74, 1.5], [1.4, 0, 0], [0, 0, 0.8]),
        patch([3.0, 0.72, 2.0], [0.9, 0, 0], [0, 0, 1.6]),
    )
    layout = Layout()
    layout.update(two)
    ids = {s.id for s in layout.slabs}
    layout.update(two)
    assert len(ids) == 2 and {s.id for s in layout.slabs} == ids


def test_nothing_floats_and_nobody_stands_in_a_table():
    table = track(1, "table", "furniture", [0, 0, 0], [2.0, 0.74, 0.9])
    lamp = track(2, "lamp", "furniture", [3, 1.4, 0], [0.4, 1.5, 0.4])  # seen too high, far away
    cup = track(3, "mug", "item", [0.3, 1.1, 0.1], [0.1, 0.1, 0.1])  # above the tabletop
    person = track(4, "person", "person", [0.5, 0, 0.1], [0.48, 1.2, 0.3])
    shelf = track(5, "bookshelf", "furniture", [-3, 0, 0], [0.8, 1.8, 0.3])
    book = track(6, "book", "item", [-3, 1.0, 0], [0.16, 0.03, 0.23])  # on a middle shelf
    objects, _ = arrange([table, lamp, cup, person, shelf, book], Layout())
    by = {t.id: t for t in objects}
    assert by[2].position[1] == 0.0
    assert by[3].position[1] == 0.74
    assert abs(by[4].position[2]) >= 0.45 + 0.2  # moved out to the long edge
    assert by[6].position[1] == 1.0


def test_a_stub_table_at_the_end_of_a_long_one_is_dropped():
    long = track(1, "table", "furniture", [0, 0, 0], [3.0, 0.74, 0.9])
    stub = track(2, "table", "furniture", [1.85, 0, 0.3], [0.5, 0.7, 0.5])
    apart = track(3, "table", "furniture", [5, 0, 0], [0.5, 0.7, 0.5])
    objects, _ = arrange([long, stub, apart], Layout())
    assert sorted(t.id for t in objects) == [1, 3]


def test_an_item_on_an_unscanned_desk_keeps_its_height():
    keyboard = track(1, "keyboard", "item", [4, 0.72, 4], [0.4, 0.03, 0.14])
    lamp = track(2, "lamp", "furniture", [4, 0.9, 5], [0.4, 1.5, 0.4])
    by = {t.id: t for t in arrange([keyboard, lamp], Layout())[0]}
    assert by[1].position[1] == 0.72 and by[2].position[1] == 0.0


def test_a_stale_copy_left_by_map_drift_is_dropped_but_two_real_ones_stay():
    def keyboard(i, x, first, last, visible):
        return track(i, "keyboard", "item", [x, 0.73, 0], [0.4, 0.03, 0.14], first_seen=first, last_seen=last,
                     visible=visible)  # fmt: skip

    old, new = keyboard(1, 0.0, 0, 10, False), keyboard(2, 0.9, 10.5, 30, True)
    assert [t.id for t in arrange([old, new], Layout())[0]] == [2]
    together = keyboard(1, 0.0, 0, 20, False), keyboard(2, 0.9, 10.5, 30, True)  # once in view at once
    assert len(arrange(list(together), Layout())[0]) == 2
    far = keyboard(1, -2.0, 0, 10, False), keyboard(2, 0.9, 10.5, 30, True)
    assert len(arrange(list(far), Layout())[0]) == 2


def test_furniture_through_a_wall_is_pushed_back_in():
    layout = Layout()
    layout.update(room())
    middle = (layout.floor[0] + layout.floor[1]) / 2
    for wall in layout.walls:
        a = wall.axis
        out = 1.0 if middle[a] < wall.offset else -1.0
        spot = np.empty(2)
        spot[a], spot[1 - a] = wall.offset - out * 0.1, (wall.lo + wall.hi) / 2  # 0.15 m through
        x, z = layout.to_space(spot)
        cabinet = track(1, "cabinet", "furniture", [x, 0, z], [0.5, 0.9, 0.5], yaw=-layout.heading)
        objects, _ = arrange([cabinet], layout)
        back = layout.to_room(objects[0].position[[0, 2]])[a]
        assert abs(out * (back - wall.offset) + 0.25) < 1e-6  # flush, on the inside


def test_a_map_nobody_still_sending_was_on_is_given_up_quickly():
    from app.services.space.space_service import restart_after

    assert restart_after(20, orphaned=True) <= 15  # the cameras that scanned it are gone
    assert restart_after(1, orphaned=True) == restart_after(1)
    assert restart_after(20) == 600
