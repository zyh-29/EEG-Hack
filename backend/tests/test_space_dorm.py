"""A real dorm room went wrong: the phone stood close to a desk, with the floor and
a raised bed far away. The desk was taken for the floor, the bed was put on top of
its own mattress (read as a table) and a laptop landed on the floor."""

import numpy as np

from app.services.space.geometry import floor_height, floor_level
from app.services.space.layout import Layout, Slab, arrange
from tests.test_space_layout import patch, scan, track


def test_a_close_desk_is_not_the_floor():
    s = scan(
        patch([0, 0.78, 0], [0.6, 0, 0], [0, 0, 1.6], step=0.01),  # near: dense
        patch([1, 0, 0], [1.5, 0, 0], [0, 0, 1.6], step=0.12),  # far: sparse, but larger
        patch([0, 2.3, 0], [0, 0, 3], [3, 0, 0], step=0.1),  # the ceiling faces down
    )
    down = np.cross(*(s.vertices[s.triangles[0][[i, 0]]][0] - s.vertices[s.triangles[0][[i, 0]]][1] for i in (1, 2)))
    tris = s.triangles if down[1] > 0 else s.triangles[:, ::-1]
    assert floor_level(s.vertices[:, 1]) > 0.7  # the point count alone is fooled
    assert abs(floor_height(s.vertices, tris)) < 0.03


def test_only_a_desk_in_view_gives_the_desk():
    s = scan(patch([0, 0.5, 0], [1, 0, 0], [0, 0, 1]))
    heights = [floor_height(s.vertices, t) for t in (s.triangles, s.triangles[:, ::-1])]
    assert sorted(h is None for h in heights) == [False, True]
    assert abs(next(h for h in heights if h is not None) - 0.5) < 0.03


def test_a_bed_stands_on_the_floor_and_its_mattress_is_no_table():
    layout = Layout(heading=0.0, slabs=[Slab(np.array([-0.6, -0.6]), np.array([0.6, 0.6]), 0.77)])
    bed = track(1, "bed", "furniture", [0, 0.5, 0], [1.4, 0.6, 1.5])
    (out,), tables = arrange([bed], layout)
    assert out.position[1] == 0 and abs(out.size[1] - 0.77) < 1e-6 and tables == []


def test_two_big_things_never_share_a_place():
    desk = track(1, "table", "furniture", [0, 0, 0], [0.6, 0.77, 3.0], hits=40)
    bed = track(2, "bed", "furniture", [0, 0, 0.2], [0.45, 0.24, 1.2], hits=5)
    drawers = track(3, "cabinet", "furniture", [0.05, 0, 0.8], [0.6, 0.9, 0.37])
    shelf = track(4, "bookshelf", "furniture", [0.05, 0, -0.8], [0.6, 1.9, 0.37])
    objects, _ = arrange([desk, bed, drawers, shelf], Layout())
    by_id = {t.id: t for t in objects}
    assert set(by_id) == {1, 3, 4}
    assert by_id[3].size[1] < by_id[1].size[1] < by_id[4].size[1]


def test_a_laptop_at_the_desks_edge_is_on_the_desk():
    desk = track(1, "table", "furniture", [0, 0, 0], [0.6, 0.77, 2.0])
    laptop = track(2, "laptop", "item", [0.55, 0.74, 0.3], [0.33, 0.22, 0.24])
    bag = track(3, "backpack", "item", [0.6, 0.1, 0.3], [0.3, 0.45, 0.2])
    _, laptop, bag = arrange([desk, laptop, bag], Layout())[0]
    assert laptop.position[1] == 0.77 and abs(laptop.position[0]) <= 0.3
    assert bag.position[1] == 0 and bag.position[0] == 0.6  # really on the floor beside it
