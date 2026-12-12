"""Where the Inventory shelves are in the 3D space.

A shelf is marked as a box on one camera's picture. That camera's depth says how
far away each part of the box is, which turns it into a flat panel in the room.
"""

from __future__ import annotations

import numpy as np

from app.schemas.observations import BoundingBox
from app.services.space.geometry_model import View

MIN_PIXELS = 12  # fewer reliable depths than this in the box: don't guess
# The picture still shows the shelf where it was marked. Otherwise (camera moved,
# someone in front) the panel stays where it was.
TRUSTED_STATES = {"setup", "checking", "live", "unavailable"}


def panel(zone: BoundingBox, view: View) -> np.ndarray | None:
    """The zone's corners as 4 x 3 points: top left, top right, bottom right,
    bottom left as the camera sees them. None when the depth there is unreliable."""
    h, w = view.depth.shape
    v, u = np.mgrid[0:h, 0:w] + 0.5
    x0, x1 = zone.x * w, (zone.x + zone.width) * w
    y0, y1 = zone.y * h, (zone.y + zone.height) * h
    inside = (u >= x0) & (u <= x1) & (v >= y0) & (v <= y1) & view.solid()
    if inside.sum() < MIN_PIXELS:
        return None
    near = 1 / view.depth[inside]
    middle = float(np.median(near))

    # A flat surface has an inverse depth that is linear in the picture. Refit on
    # what agrees, so products standing out or gaps behind them don't tilt it.
    def terms(a, b):
        return np.stack([(a - (x0 + x1) / 2) / w, (b - (y0 + y1) / 2) / h, np.ones_like(a)], -1)

    a, keep = terms(u[inside], v[inside]), np.ones(len(near), bool)
    for _ in range(4):
        plane = np.linalg.lstsq(a[keep], near[keep], rcond=None)[0]
        off = np.abs(a @ plane - near)
        keep = off <= max(2 * float(np.median(off)), 0.01 * middle)
        if keep.sum() < MIN_PIXELS:
            break

    cu, cv = np.array([x0, x1, x1, x0]), np.array([y0, y0, y1, y1])
    depth = 1 / np.clip(terms(cu, cv) @ plane, middle / 1.6, middle * 1.6)
    k = view.k
    rays = np.stack([(cu - k[0, 2]) / k[0, 0], (cv - k[1, 2]) / k[1, 1], np.ones(4)], -1)
    return (rays * depth[:, None]) @ view.c2w[:3, :3].T + view.c2w[:3, 3]
