"""People in the 3D space walk around furniture, never through it."""

import numpy as np
import pytest

from app.services.space.layout import BODY, SEATS, SITTING, Layout, _over, arrange
from tests.test_space_layout import room, track

FURNITURE = [("table", (1.6, 0.74, 0.8)), ("cabinet", (0.6, 0.9, 0.45)), ("bed", (1.4, 0.5, 2.0)),
             ("couch", (2.0, 0.8, 0.9)), ("bookshelf", (0.8, 1.8, 0.3)), ("chair", (0.5, 0.9, 0.5))]  # fmt: skip


def inside(p, things, sitting):
    return [t.name for t in things if t.kind == "furniture" and not (sitting and t.name in SEATS)
            and t.name not in ("monitor", "lamp") and _over(p, t.position, t.size, t.yaw, 0.0)]  # fmt: skip


def test_someone_walking_across_a_table_goes_round_it():
    table = track(1, "table", "furniture", [0, 0, 0], [1.6, 0.74, 0.8])
    for x in np.linspace(-1.2, 1.2, 25):
        person = track(2, "person", "person", [x, 0, 0.1], [0.48, 1.75, 0.3])
        objects, _ = arrange([table, person], Layout())
        p = objects[1].position
        assert not inside(p, objects, False), x
        assert abs(p[2]) >= 0.4 + BODY - 1e-6 or abs(p[0]) >= 0.8 + 0.22 - 1e-6


def test_someone_sitting_may_be_on_a_chair_but_not_in_a_cabinet():
    chair = track(1, "chair", "furniture", [0, 0, 0], [0.5, 0.9, 0.5])
    cabinet = track(3, "cabinet", "furniture", [3, 0, 0], [0.6, 0.9, 0.45])
    sitting = track(2, "person", "person", [0.05, 0, 0], [0.48, 1.2, 0.3])
    by = {t.id: t for t in arrange([chair, cabinet, sitting], Layout())[0]}
    assert np.allclose(by[2].position[[0, 2]], [0.05, 0])
    standing = track(2, "person", "person", [3.05, 0, 0], [0.48, 1.75, 0.3])
    by = {t.id: t for t in arrange([chair, cabinet, standing], Layout())[0]}
    assert abs(by[2].position[2]) >= 0.225 + BODY - 1e-6 or abs(by[2].position[0] - 3) >= 0.3 + BODY - 1e-6


@pytest.mark.parametrize("seed", range(40))
def test_nobody_ends_up_inside_furniture(seed):
    rng = np.random.default_rng(seed)
    layout = Layout()
    if seed % 2:
        layout.update(room(turn=rng.uniform(0, 3)))
    tracks = []
    for i in range(1, 9):
        name, size = FURNITURE[rng.integers(len(FURNITURE))]
        tracks.append(track(i, name, "furniture", [rng.uniform(0, 5), 0, rng.uniform(0, 4)], size, rng.uniform(0, 6)))
    for i in range(9, 15):
        tall = rng.choice([1.2, 1.75])
        tracks.append(track(i, "person", "person", [rng.uniform(0, 5), 0, rng.uniform(0, 4)], [0.48, tall, 0.3]))
    objects, _ = arrange(tracks, layout)
    for p in (t for t in objects if t.kind == "person"):
        assert not inside(p.position, objects, p.size[1] < SITTING), (p.id, p.position)
