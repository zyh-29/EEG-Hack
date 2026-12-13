"""The clean model: straight walls, a flat floor and tabletops.

The scanned surface is a noisy guess: torn at the edges, wavy, and drawn twice
where two camera positions disagree by a few centimeters. People expect a tidy
room instead, so this reads the room's structure out of the scan:

* rooms are mostly rectangular: find the one heading most walls share
* along each axis, upright surfaces at (nearly) the same distance are one wall
* level patches at table height are tabletops
* furniture stands on the floor and items stand on whatever is below them

Only surfaces that were actually scanned become walls; open sides stay open.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from itertools import count

import numpy as np

from app.services.space.apart import keep_apart, tables_apart
from app.services.space.mapper import Surface
from app.services.space.support import DESK_HIGH, STAND_THINGS, ground, held, on_wall
from app.services.space.objects import MEASURED, STANDS_ON_FLOOR, Sighting, Track, _rotate, face_tables

UPRIGHT = 0.3  # |normal.y| below this is a wall-like surface
LEVEL = 0.9  # ...above this a floor- or table-like one
ALIGNED = np.cos(np.radians(22))
CELL = 0.1  # m
MERGE_WALLS = 0.55  # parallel surfaces closer than this are one wall seen twice
MIN_WALL_LENGTH = 1.4
MIN_WALL_AREA = 0.6
MIN_WALL_TOP = 1.45  # lower things are furniture
# Automatic mode with an estimated size: a real wall can read a little short.
GUESSED_WALL_TOPS = {"objects": 1.3, "assumed": 1.2}
MAX_GAP = 1.0  # a hole in a wall this wide is an unseen part, not a door
CORNER_REACH = 0.9  # walls that nearly meet are joined
TABLE_HEIGHTS = (0.5, 1.05)
# Automatic mode with a size that is only estimated: a real table can sit a little
# outside the usual heights, so look a little wider rather than miss it.
GUESSED_TABLE_HEIGHTS = {"objects": (0.45, 1.15), "assumed": (0.4, 1.25)}
MIN_TABLE_AREA = 0.3
MIN_TABLE_SIDE = 0.4
MIN_JOINED_TABLE = 1.0  # m2
MAX_TABLES = 6
EMPTY_PENALTY = 1.5  # an unscanned cell costs more than a scanned one earns
CHAIR_PENALTY = 60.0
KEEP_ROUNDS = 4  # a wall must be missing this many times before it goes


@dataclass
class Wall:
    """A straight wall in room axes: at `offset` along `axis`, from lo to hi."""

    axis: int  # 0: constant x, 1: constant z (room axes)
    offset: float
    lo: float
    hi: float
    area: float = 0.0
    id: int = 0
    missed: int = 0


@dataclass
class Slab:
    """A tabletop in room axes."""

    lo: np.ndarray  # x, z
    hi: np.ndarray
    height: float
    id: int = 0
    missed: int = 0
    inferred: bool = False  # not scanned: put under items that must stand on something


@dataclass
class Layout:
    heading: float | None = None  # radians; room axes -> space
    walls: list[Wall] = field(default_factory=list)
    slabs: list[Slab] = field(default_factory=list)
    floor: tuple[np.ndarray, np.ndarray] | None = None  # lo, hi (room axes)
    fixed: bool = False
    table_heights: tuple[float, float] = TABLE_HEIGHTS  # where tabletops are looked for (m)
    wall_top: float = MIN_WALL_TOP  # a wall reaches at least this high (m)
    nudges: dict[int, np.ndarray] = field(default_factory=dict)  # track id -> move that made room for it
    patches: np.ndarray = field(default_factory=lambda: np.empty((0, 3)))  # middles of all level surface, seen from any camera
    patch_areas: np.ndarray = field(default_factory=lambda: np.empty(0))
    _ids: Iterable[int] = field(default_factory=lambda: count(1))

    def to_room(self, xz: np.ndarray) -> np.ndarray:
        c, s = np.cos(self.heading or 0.0), np.sin(self.heading or 0.0)
        return np.asarray(xz) @ np.array([[c, -s], [s, c]])

    def to_space(self, xz: np.ndarray) -> np.ndarray:
        c, s = np.cos(self.heading or 0.0), np.sin(self.heading or 0.0)
        return np.asarray(xz) @ np.array([[c, s], [-s, c]])

    def contains(self, p: np.ndarray, margin: float = 0.4) -> bool:
        if self.floor is None:
            return True
        xz = self.to_room(p[[0, 2]])
        return bool(np.all(xz > self.floor[0] - margin) and np.all(xz < self.floor[1] + margin))

    def update(self, surface: Surface, tracks: Iterable[Track] = ()) -> None:
        """Read the layout from a new scan (space frame), easing from the old one."""
        centers, normals, areas = faces(surface)
        if not len(centers):
            return
        upright = np.abs(normals[:, 1]) < UPRIGHT
        heading = room_heading(normals[upright], areas[upright])
        if heading is not None:
            if self.heading is None:
                self.heading = heading
            else:  # the same room turned by 90 degrees looks the same: take the nearest
                turn = (heading - self.heading + np.pi / 4) % (np.pi / 2) - np.pi / 4
                if abs(turn) > np.radians(12):  # first guess was wrong: start over
                    self.heading, self.walls, self.slabs = heading, [], []
                else:
                    self.heading += 0.3 * turn
        if self.heading is None:
            self.heading = 0.0
        xz = self.to_room(centers[:, [0, 2]])
        n = self.to_room(normals[:, [0, 2]])
        walls = join_corners(find_walls(xz[upright], centers[upright, 1], n[upright], areas[upright], self.wall_top))
        self.walls = self._carry(self.walls, walls, same_wall, ease_wall)
        level = np.abs(normals[:, 1]) > LEVEL
        big = level & (areas > 1e-6)
        self.patches, self.patch_areas = centers[big], areas[big]
        chairs = [t.position[[0, 2]] for t in tracks if t.name == "chair" and t.hits >= 3]
        chairs = self.to_room(np.array(chairs)) if chairs else None
        slabs = find_slabs(xz[level], centers[level, 1], areas[level], chairs, self.table_heights)
        self.slabs = self._carry(self.slabs, slabs, same_slab, ease_slab)
        self.floor = self._floor_extent(xz, centers[:, 1], areas)

    def _carry(self, old: list, new: list, same, ease) -> list:
        """Keep identities and move gently, so nothing flickers between scans."""
        out, free = [], list(old)
        for item in new:
            twin = next((o for o in free if same(o, item)), None)
            if twin is None:
                out.append(replace(item, id=next(self._ids)))
            else:
                free = [o for o in free if o is not twin]
                out.append(ease(twin, item))
        return out + [replace(o, missed=o.missed + 1) for o in free if o.missed + 1 < KEEP_ROUNDS]

    def _floor_extent(self, xz: np.ndarray, y: np.ndarray, areas: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        low = y < 1.2
        pts = xz[low] if low.sum() > 50 else xz
        lo, hi = np.percentile(pts, [4, 96], axis=0)
        for w in self.walls:
            ends = np.array([[w.offset, w.lo], [w.offset, w.hi]])
            ends = ends if w.axis == 0 else ends[:, ::-1]
            lo, hi = np.minimum(lo, ends.min(0)), np.maximum(hi, ends.max(0))
        if self.floor is not None and self.floor[0].shape == lo.shape:
            lo, hi = 0.6 * self.floor[0] + 0.4 * lo, 0.6 * self.floor[1] + 0.4 * hi
        return lo, hi


def faces(s: Surface) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Center, unit normal and area of every triangle."""
    if not len(s.triangles):
        return np.zeros((0, 3)), np.zeros((0, 3)), np.zeros(0)
    p = s.vertices[s.triangles]
    n = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    length = np.linalg.norm(n, axis=1)
    ok = length > 1e-10
    return p[ok].mean(1), n[ok] / length[ok, None], length[ok] / 2


def room_heading(normals: np.ndarray, areas: np.ndarray) -> float | None:
    """The heading shared by most upright surfaces, modulo 90 degrees."""
    if areas.sum() < 1.0:
        return None
    angle = np.arctan2(normals[:, 2], normals[:, 0]) % (np.pi / 2)
    hist, _ = np.histogram(angle, bins=45, range=(0, np.pi / 2), weights=areas)
    smooth = sum(np.roll(hist, k) for k in (-2, -1, 0, 1, 2))
    peak = (int(np.argmax(smooth)) + 0.5) * np.pi / 90
    off = (angle - peak + np.pi / 4) % (np.pi / 2) - np.pi / 4
    near = np.abs(off) < np.radians(10)
    if areas[near].sum() < 0.25 * areas.sum():
        return None
    return float(peak + np.average(off[near], weights=areas[near]))


def find_walls(xz: np.ndarray, y: np.ndarray, n: np.ndarray, areas: np.ndarray, min_top: float = MIN_WALL_TOP) -> list[Wall]:
    out: list[Wall] = []
    for axis in (0, 1):
        facing = np.abs(n[:, axis]) > ALIGNED
        at, along, h, a = xz[facing, axis], xz[facing, 1 - axis], y[facing], areas[facing]
        while a.sum() > MIN_WALL_AREA:
            # The distance with the most wall around it.
            lo = at.min()
            hist = np.bincount(((at - lo) / CELL).astype(int), weights=a)
            width = max(1, round(MERGE_WALLS / CELL))
            near = np.convolve(hist, np.ones(width), mode="same")
            middle = lo + (int(np.argmax(near)) + 0.5) * CELL
            mine = np.abs(at - middle) <= MERGE_WALLS / 2 + CELL
            if a[mine].sum() < MIN_WALL_AREA:
                break
            offset = weighted_median(at[mine], a[mine])
            for lo_, hi_ in runs(along[mine], a[mine]):
                part = mine & (along >= lo_) & (along <= hi_)
                area = float(a[part].sum())
                if hi_ - lo_ < MIN_WALL_LENGTH or area < MIN_WALL_AREA:
                    continue
                bottom, top = np.percentile(h[part], [5, 95])
                if top < min_top or top - bottom < 0.5:
                    continue
                out.append(Wall(axis, offset, lo_, hi_, area))
            at, along, h, a = at[~mine], along[~mine], h[~mine], a[~mine]
    return drop_echoes(out)


def drop_echoes(walls: list[Wall]) -> list[Wall]:
    """Position errors can show one wall twice, up to a meter apart: keep the
    better-scanned one when two parallel walls cover the same stretch."""
    kept: list[Wall] = []
    for w in sorted(walls, key=lambda w: -w.area):
        echo = any(
            k.axis == w.axis
            and abs(k.offset - w.offset) < 2 * MERGE_WALLS
            and min(k.hi, w.hi) - max(k.lo, w.lo) > 0.4 * (w.hi - w.lo)
            for k in kept
        )
        if not echo:
            kept.append(w)
    return kept


def runs(along: np.ndarray, areas: np.ndarray) -> list[tuple[float, float]]:
    """Stretches with enough surface, bridging gaps up to MAX_GAP."""
    lo = along.min()
    hist = np.bincount(((along - lo) / CELL).astype(int), weights=areas)
    filled = np.flatnonzero(hist > 0.15 * CELL)  # at least 15 cm of height was seen
    if not len(filled):
        return []
    breaks = np.flatnonzero(np.diff(filled) > MAX_GAP / CELL)
    starts, ends = np.r_[filled[0], filled[breaks + 1]], np.r_[filled[breaks], filled[-1]]
    return [(float(lo + s * CELL), float(lo + (e + 1) * CELL)) for s, e in zip(starts, ends, strict=True)]


def join_corners(walls: list[Wall]) -> list[Wall]:
    """Extend or trim walls that nearly meet so that they form a clean corner."""
    out = [replace(w) for w in walls]
    for w in out:
        for other in out:
            if other.axis == w.axis or not other.lo - CORNER_REACH < w.offset < other.hi + CORNER_REACH:
                continue
            if abs(w.lo - other.offset) < CORNER_REACH and w.hi - other.offset > MIN_WALL_LENGTH:
                w.lo = other.offset
            elif abs(w.hi - other.offset) < CORNER_REACH and other.offset - w.lo > MIN_WALL_LENGTH:
                w.hi = other.offset
    return out


def find_slabs(xz: np.ndarray, y: np.ndarray, areas: np.ndarray, chairs: np.ndarray | None = None,
               heights: tuple[float, float] = TABLE_HEIGHTS) -> list[Slab]:
    """Tabletops: level patches at table height, as rectangles in room axes.
    `chairs` (n x 2, room axes) stand around tables, never inside one."""
    import cv2

    ok = (y > heights[0]) & (y < heights[1])
    if areas[ok].sum() < MIN_TABLE_AREA:
        return []
    xz, y, areas = xz[ok], y[ok], areas[ok]
    lo = xz.min(0) - CELL
    cell = ((xz - lo) / CELL).astype(int)
    grid = np.zeros(cell.max(0) + 2)
    np.add.at(grid, (cell[:, 0], cell[:, 1]), areas)
    mask = cv2.morphologyEx((grid > 0.2 * CELL**2).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)) > 0
    worth = np.where(mask, 1.0, -EMPTY_PENALTY)
    for c in np.zeros((0, 2)) if chairs is None else chairs:
        at = ((c - lo) / CELL).astype(int)
        if np.all(at >= 0) and np.all(at < worth.shape):
            worth[tuple(at)] = -CHAIR_PENALTY
    out: list[Slab] = []
    for _ in range(3 * MAX_TABLES):
        a, b, score = best_rectangle(worth)
        if len(out) == MAX_TABLES or score * CELL**2 < MIN_TABLE_AREA:
            break
        box = np.s_[a[0] : b[0] + 1, a[1] : b[1] + 1]
        worth[box] = -CHAIR_PENALTY  # taken: the next table lies elsewhere
        inside = np.all((cell >= a) & (cell <= b), axis=1)
        if (b - a + 1).min() * CELL < MIN_TABLE_SIDE or not inside.any():
            continue
        slab = Slab(lo + a * CELL, lo + (b + 1) * CELL, weighted_median(y[inside], areas[inside]))
        touching = any(np.all(np.minimum(s.hi, slab.hi) > np.maximum(s.lo, slab.lo) - 1.5 * CELL) for s in out)
        if touching and (slab.hi - slab.lo).prod() < MIN_JOINED_TABLE:
            continue  # ragged rest of the bigger table next to it
        out.append(slab)
    return out


def best_rectangle(worth: np.ndarray) -> tuple[np.ndarray, np.ndarray, float]:
    """The rectangle of cells with the highest sum: first cell, last cell, sum."""
    best = (np.zeros(2, int), np.zeros(2, int), -np.inf)
    total = np.vstack([np.zeros(worth.shape[1]), np.cumsum(worth, axis=0)])
    for top in range(worth.shape[0]):
        # Sums of every column for all rectangles starting at this row.
        strips = total[top + 1 :] - total[top]
        run = np.hstack([np.zeros((len(strips), 1)), np.cumsum(strips, axis=1)])
        lowest = np.minimum.accumulate(run, axis=1)
        gain = run[:, 1:] - lowest[:, :-1]
        k, right = np.unravel_index(int(np.argmax(gain)), gain.shape)
        if gain[k, right] > best[2]:
            left = int(np.argmin(run[k, : right + 1]))
            best = (np.array([top, left]), np.array([top + k, right]), float(gain[k, right]))
    return best


def weighted_median(x: np.ndarray, w: np.ndarray) -> float:
    order = np.argsort(x)
    c = np.cumsum(w[order])
    return float(x[order][np.searchsorted(c, c[-1] / 2)])


def same_wall(a: Wall, b: Wall) -> bool:
    return a.axis == b.axis and abs(a.offset - b.offset) < MERGE_WALLS and min(a.hi, b.hi) > max(a.lo, b.lo)


def ease_wall(old: Wall, new: Wall, t: float = 0.4) -> Wall:
    mix = lambda a, b: (1 - t) * a + t * b  # noqa: E731
    return replace(
        new, id=old.id, offset=mix(old.offset, new.offset), lo=mix(old.lo, new.lo), hi=mix(old.hi, new.hi)
    )


def same_slab(a: Slab, b: Slab) -> bool:
    return bool(np.all(np.minimum(a.hi, b.hi) > np.maximum(a.lo, b.lo)))


def ease_slab(old: Slab, new: Slab, t: float = 0.4) -> Slab:
    return Slab(
        (1 - t) * old.lo + t * new.lo, (1 - t) * old.hi + t * new.hi, (1 - t) * old.height + t * new.height, old.id
    )


# --- objects on the layout -----------------------------------------------------------
UNDER_TABLES = {"backpack", "handbag", "box", "potted plant"}  # may well stand on the floor below one
SHELVES = {"cabinet", "bookshelf"}
SOFT = {"bed": 1.0, "couch": 1.0}  # stand on the floor; highest believable top, m
# Who keeps its place when two pieces of furniture meet: lower first.
FLOOR_KINDS = {"bed": 0, "couch": 1, "bookshelf": 2, "cabinet": 2, "potted plant": 3, "chair": 3, "trash can": 4}
HUNG = 1.2  # m: a cabinet at a wall starting above this hangs on it
TALLEST = 2.4  # m
SAME_PLACE = 0.4  # share of a footprint inside another: both can't be there
DESK_THINGS = {"monitor", "lamp"}  # furniture that stands on furniture
ITEM_REACH = 0.5  # m: ...and an item, whose place is less certain
SEAT = 0.85  # m: a "tabletop" smaller than this where a chair stands is its seat
EDGE_REACH = 0.35  # m: a cabinet this much taller than a tabletop belongs to it; something this far beside a tabletop, at its height, is on it
SEAT_GAP = 0.22  # m from a table edge to where a seated person's middle is
BODY = 0.22  # m from a standing person's middle to anything they walk past
SITTING = 1.35  # m: someone shorter than this as seen is sitting down
SEATS = {"chair", "couch", "bed"}  # someone sitting may be right on these
STUB_GAP = 0.3  # m
SUPPORTS = {"table", "cabinet", "bookshelf"}
GHOST_REACH = 0.4  # m
STALE_REACH = 1.2  # m: how far map drift can carry a re-found item from its old copy
WALL_PUSH = 1.0  # m: furniture further through a wall than this is left alone
SNAP = 0.25  # an item this close above or below a surface stands on it


def arrange(tracks: list[Track], layout: Layout) -> tuple[list[Track], list[Slab]]:
    """Copies of the tracks, put where they plausibly stand: furniture upright on
    the floor and square to the room, items on a tabletop or the floor. Returns
    them with the tabletops no detected table accounts for."""
    copies = [replace(t, position=t.position.copy(), size=t.size.copy()) for t in tracks]
    loose, taken = list(layout.slabs), []
    out: list[Track] = []
    for t in copies:
        if not layout.fixed and t.kind != "person" and not layout.contains(t.position):
            continue  # a guess far behind a window or wall
        if t.kind == "furniture" and t.name in (MEASURED.keys() | STANDS_ON_FLOOR | {"potted plant"}):
            grounded = t.position[1] < 0.35 or t.name in STANDS_ON_FLOOR
            if layout.fixed:
                grounded = t.name in STANDS_ON_FLOOR | {"bed", "couch", "table"} or t.position[1] < .06
            elif t.name in SOFT or (t.name in SHELVES and not (t.name == "cabinet" and t.position[1] >= HUNG and on_wall(t, layout))):
                top = t.position[1] + t.size[1]  # nothing this heavy stands on a table
                t.position[1], t.size[1] = 0.0, min(top, SOFT.get(t.name, TALLEST))
                grounded = False
            elif t.name == "table":  # however far off its height was measured, its legs reach the floor
                t.position[1], t.size[1] = 0.0, float(np.clip(t.position[1] + t.size[1], 0.3, DESK_HIGH))
                grounded = False
            if grounded:
                top = max(t.position[1] + t.size[1], 0.3) if t.name == "table" else t.size[1]
                t.position[1], t.size[1] = 0.0, top
        if t.kind != "person" and t.name in MEASURED and layout.heading is not None:
            t.yaw = square_to_room(t.yaw, layout.heading)
        if t.name == "table":
            center = layout.to_room(t.position[[0, 2]])
            hit = next((s for s in layout.slabs if np.all(center > s.lo - 0.2) and np.all(center < s.hi + 0.2)), None)
            if hit is not None:  # the scan knows its outline better than one detection
                if any(hit is x for x in taken):
                    continue  # a second sighting of the same table
                taken.append(hit)
                loose = [s for s in loose if s is not hit]
                t.position[[0, 2]] = layout.to_space((hit.lo + hit.hi) / 2)
                t.size = np.array([hit.hi[0] - hit.lo[0], hit.height, hit.hi[1] - hit.lo[1]])
                t.yaw = -layout.heading
        out.append(t)
    for t in out:
        if t.kind == "furniture" and t.name != "table":
            inside_walls(t, layout)
    out = separate_tables(out)
    if not layout.fixed:
        out, loose = settle_big_furniture(out, loose, layout)
    tables = [t for t in out if t.name == "table"]
    loose = [s for s in loose if not any(covered(s, t, layout) for t in tables)]
    plain = []
    for s in loose:
        x, z = layout.to_space((s.lo + s.hi) / 2)
        size = np.array([s.hi[0] - s.lo[0], s.height, s.hi[1] - s.lo[1]])
        yaw = -(layout.heading or 0.0)
        plain.append(Sighting("table", 1.0, np.array([x, 0.0, z]), size, yaw, 1.0, set()))
    # Tables never stand in each other. Settled first, so chairs line up with and
    # items stand on where each table ends up. A second copy of a table goes rather
    # than being pushed aside as another one.
    real = {t.id for t in drop_ghosts([t for t in out if t.name == "table"])}
    out = [t for t in out if t.name != "table" or t.id in real]
    out, kept = tables_apart(out, plain, layout.nudges, FLOOR_KINDS, lambda t: in_room(t, layout))
    loose = [s for s, p in zip(loose, plain, strict=True) if any(p is k for k in kept)]
    plain = kept
    face_tables([*out, *plain])  # chairs at the final tables' edges
    out = drop_ghosts(out)
    tops = [(t.position, t.size, t.yaw) for t in [*out, *plain] if t.name in SUPPORTS]
    for t in out:
        if t.kind == "person":
            walk_around(t, [*out, *plain])
    for t in out:
        if t.kind != "person" and t.name not in SUPPORTS and t.name not in STANDS_ON_FLOOR:
            if layout.fixed:
                t.position[1] = supported_height(t, layout.patches, out)
            else:
                if t.kind == "item" or t.name in DESK_THINGS:
                    onto_the_table(t, tops)
                near_top = any(abs(t.position[1] - p[1] - size[1]) < SNAP and _over(t.position, p, size, yaw) for p, size, yaw in tops)
                if near_top or not (t.kind == "item" and held(t, out)):
                    t.position[1] = resting_height(t, tops, [x for x in out if x.name in SHELVES])
    # Furniture never stands inside furniture (tables are already apart). Fixed
    # cameras place small things and people where they were measured, so only
    # furniture is sorted out for them.
    out = keep_apart(out, [x for x in [*out, *plain] if x.name == "table"], tops, layout.nudges, FLOOR_KINDS, items=not layout.fixed)
    for t in out:  # keeping people apart may have pushed one into something
        if t.kind == "person":
            walk_around(t, [*out, *plain])
    boards = [(t.name, t.position, t.size, t.yaw) for t in [*out, *plain] if t.name in SUPPORTS]
    return out, loose + ground(out, boards, [t for t in out if t.name in SHELVES], layout, _over)


def share_inside(size: np.ndarray, position: np.ndarray, yaw: float, other: Track) -> float:
    """How much of one footprint lies within another thing's."""
    steps = (np.arange(7) + 0.5) / 7 - 0.5
    spots = [position + _rotate(np.array([a * size[0], 0.0, b * size[2]]), yaw) for a in steps for b in steps]
    return float(np.mean([_over(p, other.position, other.size, other.yaw, 0.0) for p in spots]))


def _is_seat(size: np.ndarray, at: np.ndarray, yaw: float, chair: Track) -> bool:
    return max(share_inside(size, at, yaw, chair), share_inside(chair.size, chair.position, chair.yaw, Sighting(
        "table", 1.0, at, size, yaw, 1.0, set()
    ))) > 0.3  # fmt: skip


def settle_big_furniture(tracks: list[Track], slabs: list[Slab], layout: Layout) -> tuple[list[Track], list[Slab]]:
    """Beds and couches have level tops at table height, so the scan reports them
    as tabletops too. One place holds one of them: the one seen more surely. A
    cabinet reaching into a desktop is the drawers under it."""
    gone: set[int] = set()
    for soft in (t for t in tracks if t.name in SOFT):
        for table in (t for t in tracks if t.name == "table"):
            if max(share_inside(soft.size, soft.position, soft.yaw, table),
                   share_inside(table.size, table.position, table.yaw, soft)) > SAME_PLACE:  # fmt: skip
                gone.add(id(min(soft, table, key=lambda t: t.hits * t.confidence)))
    chairs = [t for t in tracks if t.name == "chair"]
    for table in (t for t in tracks if t.name == "table" and max(t.size[0], t.size[2]) < SEAT):
        if any(_is_seat(table.size, table.position, table.yaw, c) and c.hits * c.confidence > table.hits * table.confidence for c in chairs):
            gone.add(id(table))
    kept = [t for t in tracks if id(t) not in gone]
    free = []
    for s in slabs:
        x, z = layout.to_space((s.lo + s.hi) / 2)
        size, at = np.array([s.hi[0] - s.lo[0], s.height, s.hi[1] - s.lo[1]]), np.array([x, 0.0, z])
        if max(size[0], size[2]) < SEAT and any(_is_seat(size, at, -(layout.heading or 0.0), c) for c in chairs):
            continue
        soft = next(
            (t for t in kept if t.name in SOFT and share_inside(size, at, -(layout.heading or 0.0), t) > SAME_PLACE), None
        )
        if soft is None:
            free.append(s)
        else:
            soft.size[1] = s.height  # the mattress; what was measured includes pillows
    desks = [t for t in kept if t.name == "table"]
    for s in free:
        x, z = layout.to_space((s.lo + s.hi) / 2)
        size = np.array([s.hi[0] - s.lo[0], s.height, s.hi[1] - s.lo[1]])
        desks.append(Sighting("table", 1.0, np.array([x, 0.0, z]), size, -(layout.heading or 0.0), 1.0, set()))
    for t in (t for t in kept if t.name in SHELVES and t.position[1] == 0.0):
        for table in desks:
            if t.size[1] < table.size[1] - 0.02:
                continue  # fits under it
            inside = _over(t.position, table.position, table.size, table.yaw, 0.0)
            if inside and t.size[1] < table.size[1] + EDGE_REACH:
                t.size[1] = table.size[1] - 0.03
            elif share_inside(t.size, t.position, t.yaw, table) > 0:
                push_out(t, table)
    return kept, free


def push_out(t: Track, table: Track) -> None:
    """A cabinet cutting into a desk stands right beside it."""
    local = _rotate(t.position - table.position, -table.yaw)
    c, s = abs(np.cos(t.yaw - table.yaw)), abs(np.sin(t.yaw - table.yaw))
    half = np.array([c * t.size[0] + s * t.size[2], s * t.size[0] + c * t.size[2]]) / 2
    overlap = table.size[[0, 2]] / 2 + half - np.abs(local[[0, 2]])
    axis = int(np.argmin(overlap))
    local[2 * axis] += (np.sign(local[2 * axis]) or 1.0) * overlap[axis]
    t.position[[0, 2]] = (table.position + _rotate(local, table.yaw))[[0, 2]]


def onto_the_table(t: Track, tops: list) -> None:
    """Seen at desktop height just beside the desk: the desk is a bit bigger than
    the scan shows, or the item a bit off. It belongs on the desk, not in the air."""
    on = next(((p, size, yaw) for p, size, yaw in tops if _over(t.position, p, size, yaw, 0.0)), None)
    if on is not None and t.position[1] < on[0][1] + on[1][1] - SNAP:
        return  # under it
    best = None
    for p, size, yaw in tops:
        if abs(t.position[1] - (p[1] + size[1])) > SNAP:
            continue
        if on is not None and p is not on[0]:
            continue
        local = _rotate(t.position - p, -yaw)
        c, s = abs(np.cos(t.yaw - yaw)), abs(np.sin(t.yaw - yaw))
        reach = np.array([c * t.size[0] + s * t.size[2], s * t.size[0] + c * t.size[2]]) / 2  # turned as it lies
        room = np.maximum(size[[0, 2]] / 2 - reach, 0.0)
        target = np.clip(local[[0, 2]], -room, room)
        beside = np.linalg.norm(np.maximum(np.abs(local[[0, 2]]) - size[[0, 2]] / 2, 0.0))
        if beside < (ITEM_REACH if t.kind == "item" else EDGE_REACH) and (best is None or beside < best[0]):
            best = (beside, p + _rotate(np.array([target[0], 0.0, target[1]]), yaw))
    if best is not None:
        t.position[[0, 2]] = best[1][[0, 2]]


def supported_height(t: Track, patches: np.ndarray, tracks: list[Track]) -> float:
    """Require a nearby horizontal patch around the base, not just a table label."""
    y = max(0., float(t.position[1]))
    for person in tracks:
        if (person.kind == "person" and person.visible and
                np.linalg.norm((person.position - t.position)[[0, 2]]) < .65 and
                person.position[1] <= y <= person.position[1] + person.size[1]):
            return y
    if y < .035:
        return 0.
    delta = patches - t.position
    radius = np.linalg.norm(delta[:, [0, 2]], axis=1)
    # Exclude the centre of the object itself. A shelf well above table
    # height is just as valid as a desk. Avoid pulling an item up through it.
    near = patches[(radius > .045) & (radius < .19) & (delta[:, 1] > -.12) & (delta[:, 1] < .055)]
    if len(near) < 8:
        return y
    level = float(np.median(near[:, 1]))
    flat = near[np.abs(near[:, 1] - level) < .025]
    if len(flat) < max(8, .65 * len(near)):
        return y
    offsets = flat[:, [0, 2]] - t.position[[0, 2]]
    if not (np.all(offsets.min(0) < -.025) and np.all(offsets.max(0) > .025)):
        return y
    return max(0., float(np.median(flat[:, 1])))


def resting_height(t: Track, tops: list, shelves: list[Track]) -> float:
    """Nothing floats: a thing stands on the highest surface below it, or on the
    floor. Depth errors put far-away things too high (a lamp in mid-air) as
    often as too low. Shelves and cabinets hold things at any height, and a
    small item over no known surface keeps its height (an unscanned desk)."""
    if any(_over(t.position, s.position, s.size, s.yaw) and t.position[1] < s.position[1] + s.size[1] for s in shelves):
        return float(t.position[1])
    heights = [p[1] + size[1] for p, size, yaw in tops if _over(t.position, p, size, yaw)]
    if t.name in UNDER_TABLES and t.position[1] < SNAP:
        return 0.0  # a bag under the table
    # Cameras look down on tables: what seems to be inside one lies on top.
    inside = [y for y in heights if y >= t.position[1]]
    if inside:
        return min(inside)
    if heights:
        return max(heights)
    if (t.kind == "item" or t.name in STAND_THINGS) and t.position[1] > SNAP:
        # No known surface below, but it was seen up there: on a desk or shelf the
        # scan missed. It keeps its height and gets a stand (see support.ground).
        return float(t.position[1])
    return 0.0


def inside_walls(t: Track, layout: Layout) -> None:
    """Furniture stands in the room: a cabinet poking through a scanned wall is
    pushed back in, flush with it. Depth is least sure right at walls."""
    if layout.floor is None or not layout.walls:
        return
    middle = (layout.floor[0] + layout.floor[1]) / 2
    turn = t.yaw + (layout.heading or 0.0)
    c, s = abs(np.cos(turn)), abs(np.sin(turn))
    half = np.array([c * t.size[0] + s * t.size[2], s * t.size[0] + c * t.size[2]]) / 2  # room x, z
    xz = layout.to_room(t.position[[0, 2]])
    for w in layout.walls:
        a, b = w.axis, 1 - w.axis
        if not w.lo - half[b] < xz[b] < w.hi + half[b]:
            continue  # beside the wall, not at it
        side = 1.0 if middle[a] < w.offset else -1.0  # which way is out
        through = side * (xz[a] - w.offset) + half[a]
        if 0 < through < WALL_PUSH:
            xz[a] -= side * through
    t.position[[0, 2]] = layout.to_space(xz)


def in_room(t: Track, layout: Layout):
    """Spots (space x, z) where table `t` pokes no further past the scanned floor
    than it already does: making room for it never pushes it through a wall."""
    if layout.floor is None or not layout.walls:
        return lambda xz: np.ones(len(xz), bool)
    lo, hi = layout.floor
    turn = t.yaw + (layout.heading or 0.0)
    c, s = abs(np.cos(turn)), abs(np.sin(turn))
    half = np.array([c * t.size[0] + s * t.size[2], s * t.size[0] + c * t.size[2]]) / 2  # room x, z

    def out(xz: np.ndarray) -> np.ndarray:
        r = layout.to_room(np.atleast_2d(xz))
        return (np.maximum(lo + half - r, 0) + np.maximum(r + half - hi, 0)).sum(axis=1)

    now = out(t.position[[0, 2]])[0]
    return lambda xz: out(xz) <= now + 1e-6


def walk_around(person: Track, things: list) -> None:
    """Nobody walks through furniture. Someone measured inside a piece is put just
    outside its nearest side: at a table's edge, where they would sit, or beside a
    cabinet, bed or chair. Someone sitting may be on a chair, couch or bed."""
    sitting = person.size[1] < SITTING
    blocks = [
        t for t in things
        if t is not person and t.kind == "furniture" and t.name not in DESK_THINGS and not (sitting and t.name in SEATS)
    ]  # fmt: skip
    for _ in range(4):  # a way out of one piece can lead into the next
        inside = False
        for t in blocks:
            room = SEAT_GAP if t.name == "table" else BODY
            local = _rotate(person.position - t.position, -t.yaw)
            half = t.size[[0, 2]] / 2 + room
            gap = half - np.abs(local[[0, 2]])
            if np.any(gap <= 1e-6):
                continue
            inside = True
            axis = 2 * int(np.argmin(gap))
            local[axis] = (np.sign(local[axis]) or 1.0) * half[axis // 2]
            person.position[[0, 2]] = (t.position + _rotate(local, t.yaw))[[0, 2]]
        if not inside:
            return


def separate_tables(tracks: list[Track]) -> list[Track]:
    """Tables can't overlap: of two that do, keep the larger. A small "table"
    right at the end of a big one is usually the same table, seen in part."""
    kept: list[Track] = []
    for t in sorted((t for t in tracks if t.name == "table"), key=lambda t: -t.size[0] * t.size[2]):
        area = t.size[0] * t.size[2]
        if not any(
            _over(t.position, k.position, k.size, k.yaw, 0.1)
            or (area < 0.5 * k.size[0] * k.size[2] and _touches(t, k, STUB_GAP))
            for k in kept
        ):
            kept.append(t)
    return [t for t in tracks if t.name != "table" or any(t is k for k in kept)]


def _touches(a: Track, b: Track, gap: float) -> bool:
    """Do two footprints come within `gap` of each other (corners checked)?"""
    w, d = a.size[0] / 2, a.size[2] / 2
    corners = [a.position + _rotate(np.array([x, 0.0, z]), a.yaw) for x in (-w, 0, w) for z in (-d, 0, d)]
    return any(_over(c, b.position, b.size, b.yaw, gap) for c in corners)


def covered(s: Slab, table: Track, layout: Layout) -> bool:
    """Does this scanned tabletop lie (mostly) within a detected table, or around it?"""
    grid = np.stack(np.meshgrid(*(np.linspace(a, b, 5) for a, b in zip(s.lo, s.hi, strict=True))), -1).reshape(-1, 2)
    xz = layout.to_space(grid)
    inside = [_over(np.array([x, 0, z]), table.position, table.size, table.yaw, 0.05) for x, z in xz]
    return float(np.mean(inside)) > 0.2


def drop_ghosts(tracks: list[Track]) -> list[Track]:
    """A moving camera can leave a second copy of a thing beside it. Two chairs
    can't stand inside each other, and an item that is in view right now isn't
    also still at its old spot next to it."""
    kept: list[Track] = []
    for t in sorted(tracks, key=lambda t: (t.kind == "item" and not t.visible, -t.hits, t.id)):
        ghost = t.kind != "person" and any(
            k.name == t.name
            and (t.kind == "furniture" or not t.visible)
            and np.linalg.norm((k.position - t.position)[[0, 2]])
            < (0.8 * min(k.size[0], t.size[0]) if t.kind == "furniture" else GHOST_REACH)
            for k in kept
        )
        if not ghost:
            kept.append(t)
    return sorted((t for t in kept if not stale(t, kept)), key=lambda t: t.id)


def stale(t: Track, tracks: list[Track]) -> bool:
    """When the map drifts, a thing seen again may start a new track instead of
    joining its old one. The old copy stopped being seen just as the new one
    appeared, nearby: it is the same thing and its old spot is the wrong answer
    to "where is it?". Two real ones are seen together at some point."""
    return t.kind == "item" and any(
        k is not t
        and k.name == t.name
        and k.kind == "item"
        and t.last_seen <= k.first_seen + 1.0
        and k.last_seen > t.last_seen
        and np.linalg.norm((k.position - t.position)[[0, 2]]) < STALE_REACH
        for k in tracks
    )


def square_to_room(yaw: float, heading: float, limit: float = 30) -> float:
    """Turn to the nearest room axis unless it clearly stands at an angle."""
    off = (yaw + heading + np.pi / 4) % (np.pi / 2) - np.pi / 4
    return yaw - off if abs(off) < np.radians(limit) else yaw


def _over(p: np.ndarray, center: np.ndarray, size: np.ndarray, yaw: float, margin: float = 0.12) -> bool:
    c, s = np.cos(yaw), np.sin(yaw)
    dx, dz = p[0] - center[0], p[2] - center[2]
    return abs(c * dx - s * dz) < size[0] / 2 + margin and abs(s * dx + c * dz) < size[2] / 2 + margin
