"""Nothing floats: every object ends up standing on something that is shown.

The tracker measures where things are; noise in depth, and the room estimate being
refined, can leave them hanging in the air. This is the last step before drawing.
It names what each thing stands on (floor, a table, a shelf, a wall, a hand) and,
for an item seen at desk height where no desk was recognized, adds a plain stand
under it: dropping it to the floor would give the wrong answer to "where is it?".
"""

from __future__ import annotations

from collections import deque
from typing import TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    from app.services.space.layout import Layout, Slab
    from app.services.space.objects import Track

TOUCHING = 0.03  # m: closer than this to a surface is on it
HAND_REACH = 0.45  # m between a person's middle and something they hold
WALL_REACH = 0.35  # m from a wall to the back of something hanging on it
WALL_THINGS = {"cabinet", "monitor"}
STAND_THINGS = {"monitor"}  # furniture that stands on furniture, like items do
DESK_HIGH = 1.15  # m: without other evidence nothing is believed to stand higher
PATCH_REACH = 0.2  # m
PATCH_AREA = 0.01  # m2 of level surface that counts as evidence
SAME_STAND = 0.6  # m
SAME_HEIGHT = 0.12
MARGIN = 0.08  # m of stand around its items
MIN_STAND = 0.3


class FloorMemory:
    """The floor doesn't move, but single estimates of it do (a desk fills the
    picture, a corner is scanned badly). Remembers recent ones and follows a
    change only once it repeats."""

    def __init__(self, size: int = 7) -> None:
        self.seen: deque[float] = deque(maxlen=size)

    def settle(self, level: float) -> float:
        self.seen.append(level)
        usual = float(np.median(self.seen))
        # A lower level is better evidence: the real floor has come into view below a
        # desk. The other way round it has to be seen once more.
        for n, changed in ((2, level < usual - 0.2), (3, level > usual + 0.1)):
            last = list(self.seen)[-n:]
            if changed and len(last) == n and np.ptp(last) < 0.08:
                self.seen = deque(last, maxlen=self.seen.maxlen)
                return float(np.median(last))
        return usual

    def clear(self) -> None:
        self.seen.clear()


def held(t: Track, tracks: list[Track]) -> bool:
    """In someone's hand: right at a person in view, between knee and head."""
    return any(
        p.kind == "person" and p.visible
        and np.linalg.norm((p.position - t.position)[[0, 2]]) < HAND_REACH
        and p.position[1] + 0.3 * p.size[1] <= t.position[1] <= p.position[1] + p.size[1]
        for p in tracks
    )  # fmt: skip


def on_wall(t: Track, layout: Layout) -> bool:
    xz = layout.to_room(t.position[[0, 2]])
    return any(
        abs(xz[w.axis] - w.offset) < t.size[2] / 2 + WALL_REACH and w.lo - 0.2 < xz[1 - w.axis] < w.hi + 0.2
        for w in layout.walls
    )


def scanned_surface(t: Track, layout: Layout) -> float | None:
    """Height of a level surface measured around and just below a thing: a shelf or
    ledge too small or too high to be recognized as a table."""
    if not len(layout.patches):
        return None
    off = layout.patches - t.position
    below = 0.12 if layout.fixed else 0.3  # a calibrated rig measures heights better
    near = (np.linalg.norm(off[:, [0, 2]], axis=1) < PATCH_REACH) & (off[:, 1] > -below) & (off[:, 1] < 0.08)
    y, area = layout.patches[near, 1], layout.patch_areas[near]
    if area.sum() < PATCH_AREA:
        return None
    order = np.argsort(y)
    share = np.cumsum(area[order])
    level = float(y[order][np.searchsorted(share, share[-1] / 2)])
    return level if area[np.abs(y - level) < 0.04].sum() > 0.6 * area.sum() else None


def ground(tracks: list[Track], boards: list, shelves: list[Track], layout: Layout, over) -> list[Slab]:
    """Put everything on something and note what (`Track.on`). `boards`: (name,
    position, size, yaw) of all that has a top; `over(p, position, size, yaw)`: is p
    above it. Returns the stands to draw under items on unrecognized surfaces."""
    adrift: list[Track] = []
    for t in tracks:
        y = float(t.position[1])
        if t.kind == "person":
            t.position[1], t.on = 0.0, "floor"
            continue
        if y < TOUCHING:
            t.position[1], t.on = 0.0, "floor"
            continue
        under = [(p[1] + size[1], name) for name, p, size, yaw in boards if p is not t.position and over(t.position, p, size, yaw)]
        hit = min(under, key=lambda b: abs(b[0] - y), default=None)
        if hit is not None and abs(hit[0] - y) < TOUCHING:
            t.position[1], t.on = hit
            continue
        shelf = next((s for s in shelves if s is not t and y < s.position[1] + s.size[1] and over(t.position, s.position, s.size, s.yaw)), None)
        if shelf is not None:
            t.on = shelf.name
        elif t.kind == "item" and held(t, tracks):
            t.on = "hand"
        elif t.name in WALL_THINGS and y > 0.9 and on_wall(t, layout):
            t.on = "wall"
        elif t.kind == "item" or t.name in STAND_THINGS:
            found = scanned_surface(t, layout)
            if found is not None:
                t.position[1] = max(found, 0.0)
            elif not layout.fixed and y > DESK_HIGH:  # far things are measured too high
                t.position[1], t.on = max([b for b in under if b[0] < y], default=(0.0, "floor"))
                continue
            adrift.append(t)
        else:  # furniture stands on the floor
            t.position[1], t.on = 0.0, "floor"
    return stands(adrift, layout)


def stands(items: list[Track], layout: Layout) -> list[Slab]:
    """One stand for things side by side at about the same height."""
    from app.services.space.layout import Slab

    groups: list[list[Track]] = []
    for t in sorted(items, key=lambda t: t.id):
        group = next((
            g for g in groups
            if any(np.linalg.norm((x.position - t.position)[[0, 2]]) < SAME_STAND for x in g)
            and abs(g[0].position[1] - t.position[1]) < SAME_HEIGHT
        ), None)  # fmt: skip
        if group is None:
            groups.append([t])
        else:
            group.append(t)
    out = []
    for g in groups:
        height = float(np.median([t.position[1] for t in g]))
        at = layout.to_room(np.array([t.position[[0, 2]] for t in g]))
        reach = np.array([[np.hypot(t.size[0], t.size[2]) / 2 + MARGIN] for t in g])
        lo, hi = (at - reach).min(0), (at + reach).max(0)
        grow = np.maximum(MIN_STAND - (hi - lo), 0.0) / 2
        for t in g:
            t.position[1], t.on = height, "surface"
        out.append(Slab(lo - grow, hi + grow, height, id=-g[0].id, inferred=True))  # ids below 0: never a scanned one's
    return out
