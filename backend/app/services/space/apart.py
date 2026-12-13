"""Nothing in the model stands inside anything else.

Depth errors put things a little into each other. Each thing is moved the
shortest way to a free spot, the surest and biggest staying where they are. What
finds no free spot and has a look-alike there is that same thing seen twice."""

from __future__ import annotations

from collections.abc import Sequence
from functools import lru_cache
from types import SimpleNamespace
from typing import Any

import numpy as np

TOUCH = 0.015  # m two things may reach into each other: they touch
ROOM = 0.02  # m left around a thing that is moved, so it doesn't have to move again
SETTLED = 0.03  # m of extra room before a moved thing goes back to its measured spot
TUCK = 0.22  # m a chair reaches under a tabletop
SAME_LEVEL = 0.06  # m: standing on the same surface
PEOPLE_GAP = 0.5  # m between two people's middles; closer than SAME_PERSON is one
SAME_PERSON = 0.4
# The browser's table model (frontend models.ts, `table`) has round legs 5 cm
# across whose middles are 4.5 cm in from each side of the top.
LEG = 0.07  # m: side of the square kept clear around a leg, a little more than the model's
LEG_INSET = 0.045  # m from each side of the tabletop to the middle of a leg


def corners(t: Any, grow: float = 0.0) -> np.ndarray:
    """Footprint corners (4 x 2: x, z)."""
    c, s = np.cos(t.yaw), np.sin(t.yaw)
    right, front = np.array([c, -s]) * (t.size[0] / 2 + grow), np.array([s, c]) * (t.size[2] / 2 + grow)
    middle = np.asarray(t.position)[[0, 2]]
    return np.array([middle + a * right + b * front for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))])


def overlap(a: np.ndarray, b: np.ndarray) -> float:
    """How deep two footprints reach into each other (m); 0 or less: apart."""
    return float(_overlaps(a, np.zeros((1, 2)), b)[0])


def _overlaps(shape: np.ndarray, moves: np.ndarray, other: np.ndarray) -> np.ndarray:
    """The same for one footprint after each of many moves."""
    depth = np.full(len(moves), np.inf)
    for s in (shape, other):
        for i in range(2):
            edge = s[i + 1] - s[i]
            axis = np.array([-edge[1], edge[0]]) / (np.linalg.norm(edge) + 1e-9)
            p, q, shift = shape @ axis, other @ axis, moves @ axis
            depth = np.minimum(depth, np.minimum(p.max() + shift, q.max()) - np.maximum(p.min() + shift, q.min()))
    return depth


@lru_cache(maxsize=4)
def _rings(reach: float) -> np.ndarray:
    """Moves to try, the shortest first."""
    step = 0.03 if reach < 0.5 else 0.06
    out = []
    for r in np.arange(step, reach + 1e-6, step):
        turns = np.linspace(0, 2 * np.pi, max(8, int(2 * np.pi * r / step)), endpoint=False)
        out.append(np.stack([np.cos(turns), np.sin(turns)], -1) * r)
    return np.concatenate(out)


def find_room(t: Any, shape: np.ndarray, others: Sequence[np.ndarray], reach: float, nudges: dict, fits) -> bool:
    """Move `t` to the nearest free spot. The last move is kept while it still
    works, so things don't hop about between updates. False: no room."""
    at = np.asarray(t.position)[[0, 2]]

    def free(moves: np.ndarray, gap: float) -> np.ndarray:
        good = fits(at + moves)
        for o in others:
            if not good.any():
                break
            good[good] = _overlaps(shape, moves[good], o) <= TOUCH - gap
        return good

    before = nudges.get(t.id)
    if free(np.zeros((1, 2)), SETTLED if before is not None else 0.0)[0]:
        nudges.pop(t.id, None)
        return True
    if before is not None and free(before[None], 0.0)[0]:
        move = before
    else:
        rings = _rings(reach)
        good = free(rings, ROOM)
        if not good.any():
            return False
        move = rings[int(np.argmax(good))]
    nudges[t.id] = move
    t.position[[0, 2]] += move
    return True


def legs(table: Any) -> list[np.ndarray]:
    """Footprints of a table's four legs: a chair can tuck under the top, not through these."""
    half = np.maximum(np.asarray(table.size)[[0, 2]] / 2 - LEG_INSET, 0.0)
    c, s = np.cos(table.yaw), np.sin(table.yaw)
    out = []
    for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        x, z = a * half[0], b * half[1]
        middle = np.asarray(table.position)[[0, 2]] + np.array([c * x + s * z, -s * x + c * z])
        leg = SimpleNamespace(position=np.array([middle[0], 0.0, middle[1]]), size=np.array([LEG, 0.0, LEG]), yaw=table.yaw)
        out.append(corners(leg))
    return out


def tables_apart(tracks: list, scanned: list, nudges: dict, floor_kinds: dict, room=None) -> tuple[list, list]:
    """Tables don't stand in each other. Scanned tabletops (`scanned`) hold their
    place; detected tables find room around them and each other, the surest first,
    and what stands on one moves with it. A detected table that only fits where a
    scanned tabletop is, is that tabletop seen by a camera: the scan's copy goes,
    not the table. One that finds no room among other detected tables is a second
    look at one of them. Returns the tracks and the scanned tabletops left.
    `room(t)`, if given, says which spots keep table `t` inside the walls.

    Run this before chairs are put at table edges and items onto tabletops, so
    they follow the table's final place."""
    # A table moved aside last time goes after the ones standing where they were
    # measured: two equally sure tables don't take turns moving.
    detected = sorted((t for t in tracks if t.name == "table"), key=lambda t: (t.id in nudges, -_sure(t), t.id))
    left = list(scanned)
    placed: list[np.ndarray] = []
    gone: set[int] = set()
    for t in detected:
        was = t.position.copy()
        fits = room(t) if room else _everywhere
        if not find_room(t, corners(t), [corners(s) for s in left] + placed, 0.6, nudges, fits):
            rest = [s for s in left if overlap(corners(t), corners(s)) <= TOUCH]
            if len(rest) == len(left) or not find_room(t, corners(t), [corners(s) for s in rest] + placed, 0.6, nudges, fits):
                gone.add(t.id)
                continue
            left = rest
        placed.append(corners(t))
        _carry(t, was, tracks, floor_kinds, [corners(s) for s in left] + placed[:-1])
    return [t for t in tracks if t.id not in gone], left


def _carry(t: Any, was: np.ndarray, tracks: list, floor_kinds: dict, others: Sequence[np.ndarray] = ()) -> None:
    """Things standing on (or in) furniture that was moved aside move with it,
    unless they also lie over something else that stayed."""
    move = (t.position - was)[[0, 2]]
    if not move.any():
        return
    half = np.asarray(t.size)[[0, 2]] / 2 + 0.02
    top = was[1] + t.size[1]
    for x in tracks:
        if x is t or x.kind == "person" or x.name == "table" or x.name in floor_kinds:
            continue
        if not SAME_LEVEL / 2 < x.position[1] < top + 0.35:
            continue  # on the floor beside it, or far above
        spot = x.position[[0, 2]]
        if not np.all(np.abs(_local(spot, was, t.yaw)[0]) <= half):
            continue
        if any(_holds(o, spot) for o in others):
            continue
        x.position[[0, 2]] += move


def _holds(shape: np.ndarray, p: np.ndarray) -> bool:
    """Is point p (x, z) within a footprint (corners in order)?"""
    edges, to_p = np.roll(shape, -1, 0) - shape, p - shape
    cross = edges[:, 0] * to_p[:, 1] - edges[:, 1] * to_p[:, 0]
    return bool(np.all(cross >= 0) or np.all(cross <= 0))


def _everywhere(xz: np.ndarray) -> np.ndarray:
    return np.ones(len(xz), bool)


def _sure(t: Any) -> float:
    return t.hits * t.confidence


def keep_apart(tracks: list, tables: list, tops: list, nudges: dict, floor_kinds: dict, items: bool = True) -> list:
    """`tables`: every tabletop, held where it is (see `tables_apart`). `tops`:
    (position, size, yaw) of everything items can stand on. `floor_kinds`: name ->
    rank for floor-standing furniture. `items`: also sort out small things on the
    same surface, and people; without it only furniture is moved (fixed cameras
    measure the rest well enough)."""
    gone: set[int] = set()
    everywhere, sure = _everywhere, _sure

    # Furniture on the floor: tables hold their place, the rest finds room around them.
    placed: list[tuple[Any, np.ndarray]] = []
    for t in sorted((t for t in tracks if t.name in floor_kinds), key=lambda t: (floor_kinds[t.name], -sure(t), t.id)):
        tuck = TUCK if t.name == "chair" else 0.0
        under = [x for x in tables if t.size[1] > x.size[1] - 0.02]
        blocks = [corners(x, -min(tuck, 0.45 * min(x.size[0], x.size[2]))) for x in under]
        if tuck:
            blocks += [leg for x in under for leg in legs(x)]
        blocks += [shape for _, shape in placed]
        was = t.position.copy()
        if find_room(t, corners(t), blocks, 0.8, nudges, everywhere):
            placed.append((t, corners(t)))
            if any(p is t.position for p, _, _ in tops):  # a cabinet: what is on or in it goes along
                _carry(t, was, tracks, floor_kinds)
        else:
            gone.add(t.id)  # squeezed between surer things: a second look at one of them

    # Things on the same surface, bigger ones first.
    loose = [t for t in tracks if items and t.kind != "person" and t.name not in floor_kinds and t.name != "table"]
    spots: list[tuple[Any, np.ndarray]] = []
    for t in sorted(loose, key=lambda t: (-round(float(t.size[0] * t.size[2]), 2), -sure(t), t.id)):
        level = [(x, shape) for x, shape in spots if abs(x.position[1] - t.position[1]) < SAME_LEVEL]
        blocks = [shape for _, shape in level]
        if t.position[1] < SAME_LEVEL:
            blocks += [shape for _, shape in placed]
        board = next((b for b in tops if _on(t, b)), None)
        if find_room(t, corners(t), blocks, 0.45, nudges, everywhere if board is None else _inside(board, t)):
            spots.append((t, corners(t)))
        elif any(x.name == t.name for x, _ in level):
            gone.add(t.id)
        else:
            spots.append((t, corners(t)))  # a crammed desk: better shown than missing

    people: list = []
    for t in sorted((t for t in tracks if items and t.kind == "person"), key=lambda t: (-t.hits, t.id)):
        near = next((p for p in people if np.linalg.norm((p.position - t.position)[[0, 2]]) < PEOPLE_GAP), None)
        if near is not None:
            away = (t.position - near.position)[[0, 2]]
            apart = float(np.linalg.norm(away))
            if apart < SAME_PERSON:
                gone.add(t.id)
                continue
            t.position[[0, 2]] = near.position[[0, 2]] + away / apart * PEOPLE_GAP
        people.append(t)
    alive = {t.id for t in tracks}
    for lost in [i for i in nudges if i not in alive]:
        del nudges[lost]
    return [t for t in tracks if t.id not in gone]


def _local(xz: np.ndarray, position, yaw: float) -> np.ndarray:
    """Points (n x 2) in the axes of something turned by `yaw`."""
    c, s = np.cos(yaw), np.sin(yaw)
    d = np.atleast_2d(xz) - np.asarray(position)[[0, 2]]
    return np.stack([c * d[:, 0] - s * d[:, 1], s * d[:, 0] + c * d[:, 1]], -1)


def _on(t: Any, board) -> bool:
    position, size, yaw = board
    level = abs(t.position[1] - (position[1] + size[1])) < SAME_LEVEL
    return level and bool(np.all(np.abs(_local(t.position[[0, 2]], position, yaw)) <= size[[0, 2]] / 2 + 0.02))


def _inside(board, t: Any):
    """Is all of `t` on this surface when its middle is at xz? (The middle alone
    for something bigger than the surface.)"""
    position, size, yaw = board
    c, s = abs(np.cos(t.yaw - yaw)), abs(np.sin(t.yaw - yaw))
    half = np.array([c * t.size[0] + s * t.size[2], s * t.size[0] + c * t.size[2]]) / 2
    room = np.maximum(size[[0, 2]] / 2 - half, 0.0) + 0.005
    return lambda xz: np.all(np.abs(_local(xz, position, yaw)) <= room, axis=1)
