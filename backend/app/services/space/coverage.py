"""How much of the room has been scanned, direction by direction.

People scanning a room forget a side: they sweep the desk and the door and
never turn around. To guide them the room is split into equal slices around
its middle, like a clock face. A slice counts as seen once surfaces near the
room's edge in that direction were measured. Every measured surface came from
a keyframe that looked at it, so "surface near the edge" already means "some
camera looked that way" - and, unlike checking only where cameras pointed, it
ignores glances that hit nothing (a blurred or rejected image).

Only the outer part of each slice counts: a camera standing south of the
middle and looking north also measures the floor just south of the middle,
which says nothing about the south wall.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from app.services.space.layout import Layout, faces
from app.services.space.mapper import Surface

SECTORS = 16
OUTER = 0.6  # only surfaces beyond this share of the way to the room's edge count
MIN_REACH = 1.5  # m; even a tiny scanned patch stands in a room at least this big
STANDING_ROOM = 0.6  # m; the room reaches at least this far past every camera
MIN_AREA = 0.12  # m2 of measured surface that make a slice seen
SHARE_OF_TYPICAL = 0.1  # ...and at least this share of a typical seen slice (stray specks don't count)


@dataclass
class Coverage:
    center: np.ndarray  # x, z (space)
    seen: np.ndarray  # (SECTORS,) bool; slice i spans bearings [i, i + 1) * 2 pi / SECTORS
    reach: np.ndarray  # (SECTORS,) m from the center to the room's edge, mid-slice
    area: np.ndarray  # (SECTORS,) m2 of measured surface in the outer part

    @property
    def scanned(self) -> float:
        return float(self.seen.mean())

    def biggest_gap(self) -> tuple[float, int] | None:
        """Bearing (radians) of the middle of the widest run of unseen slices,
        and how many slices it spans. None when everything is seen."""
        return biggest_gap(self.seen)


def bearing(xz: np.ndarray, center: np.ndarray) -> np.ndarray:
    """Angle around y, measured from +x toward +z, in [0, 2 pi)."""
    d = np.asarray(xz) - center
    return np.arctan2(d[..., 1], d[..., 0]) % (2 * np.pi)


def sector_of(angles: np.ndarray, n: int = SECTORS) -> np.ndarray:
    return np.minimum((angles / (2 * np.pi) * n).astype(int), n - 1)


def middles(n: int = SECTORS) -> np.ndarray:
    return (np.arange(n) + 0.5) * 2 * np.pi / n


def room_box(cameras: np.ndarray, layout: Layout) -> tuple[np.ndarray, np.ndarray]:
    """The room's rectangle in room axes: the scanned floor, grown to hold every
    camera with some space around it. Cameras stand in the room, but the floor
    under and behind them is never in view, so the scanned floor alone would put
    the middle of the room inside whatever the first image showed."""
    lo, hi = layout.floor
    if len(cameras):
        at = layout.to_room(cameras)
        lo, hi = np.minimum(lo, at.min(0) - STANDING_ROOM), np.maximum(hi, at.max(0) + STANDING_ROOM)
    return lo, hi


def edge_distance(center: np.ndarray, angles: np.ndarray, box: tuple[np.ndarray, np.ndarray]) -> np.ndarray:
    """From the center (room axes) to the box's edge along each bearing (room axes)."""
    lo, hi = box
    d = np.stack([np.cos(angles), np.sin(angles)], 1)
    with np.errstate(divide="ignore", invalid="ignore"):
        t = np.where(d > 0, (hi - center) / d, np.where(d < 0, (lo - center) / d, np.inf))
    return np.maximum(t.min(1), 0.0)


def measure(surface: Surface, cameras: np.ndarray, layout: Layout, n: int = SECTORS) -> Coverage | None:
    """Coverage of a scan in the space frame. `cameras`: keyframe positions
    (k x 3). Cheap enough to run on every map rebuild."""
    centers, _, areas = faces(surface)
    if not len(centers) or layout.floor is None or layout.heading is None:
        return None
    box = room_box(np.asarray(cameras, float).reshape(-1, 3)[:, [0, 2]], layout)
    middle = (box[0] + box[1]) / 2
    center = layout.to_space(middle)
    # Bearings are in the space frame; the box is in room axes, turned by the heading.
    reach = np.maximum(edge_distance(middle, middles(n) - layout.heading, box), MIN_REACH)
    xz = centers[:, [0, 2]]
    at = sector_of(bearing(xz, center), n)
    outer = np.linalg.norm(xz - center, axis=1) >= OUTER * reach[at]
    area = np.bincount(at[outer], weights=areas[outer], minlength=n)
    typical = np.median(area[area >= MIN_AREA]) if np.any(area >= MIN_AREA) else 0.0
    seen = area >= max(MIN_AREA, SHARE_OF_TYPICAL * typical)
    return Coverage(np.asarray(center, float), seen, reach, area)


def biggest_gap(seen: np.ndarray) -> tuple[float, int] | None:
    """Widest circular run of unseen slices: bearing of its middle, width."""
    n = len(seen)
    if seen.all():
        return None
    if not seen.any():
        return 0.0, n
    start = int(np.flatnonzero(seen)[0])  # walk the circle from a seen slice
    best, run = (0, 0), 0
    for k in range(1, n + 1):
        i = (start + k) % n
        if seen[i]:
            run = 0
            continue
        run += 1
        if run > best[1]:
            best = (i - run + 1, run)
    first, width = best
    return float(((first + width / 2) * 2 * np.pi / n) % (2 * np.pi)), width
