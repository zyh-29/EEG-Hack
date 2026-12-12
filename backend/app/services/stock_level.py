"""How full is a shelf? Compares it with a photo of it full and a photo of it empty.

The shelf's area is split into small patches, each described by DINOv2 (the model
My items already uses). A patch counts as stocked when it looks more like some
product on the full shelf than like the empty shelf around that spot. The level is
the share of stocked patches. Products may be turned, shuffled or swapped with
each other: they still look like products.

Checked on composites of real shelf photos with a known number of products taken
out, changed light, camera noise and small shifts (600 cases): 3% mean error, 8%
at the 90th percentile. Not yet measured in a real store. It sees the front of the shelf only, so this is a level,
not an exact count.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

PATCHES = 384  # patches per shelf area, whatever its shape
SAME_SIMILARITY = 0.6  # full vs empty: patches more alike than this show no product (frame, price tags)
MIN_PRODUCT_SHARE = 0.05  # full and empty photos must differ in at least this share of patches
PRODUCT_MARGIN = 0.08  # a patch must look this much more like a product; gaps read too full without it
NEIGHBOURS = 2  # patches a small camera shift may move the background
MIN_MATCH = 0.42  # below this the camera no longer sees this shelf (real ones measured >= 0.48)


@dataclass(frozen=True)
class Reading:
    level: float  # 0 (empty) to 1 (as full as the reference)
    match: float  # how well the view fits the two reference photos

    @property
    def recognized(self) -> bool:
        return self.match >= MIN_MATCH


def grid_for(width: int, height: int) -> tuple[int, int]:
    """Columns and rows of patches for an area of this shape."""
    cols = round((PATCHES * width / max(1, height)) ** 0.5)
    cols = min(48, max(8, cols))
    return cols, min(48, max(8, round(PATCHES / cols)))


class ShelfReference:
    """Patch features (n x d, unit length) of one shelf full and empty."""

    def __init__(self, full: np.ndarray, empty: np.ndarray, grid: tuple[int, int]) -> None:
        self.grid = grid
        self.empty = empty
        self.product = (full * empty).sum(1) < SAME_SIMILARITY
        self.products = full[self.product]
        cols, rows = grid
        x, y = (a.ravel() for a in np.meshgrid(np.arange(cols), np.arange(rows)))
        self._near = np.maximum(np.abs(x[:, None] - x), np.abs(y[:, None] - y)) <= NEIGHBOURS

    @property
    def usable(self) -> bool:
        """False when the two photos show the same thing."""
        return float(self.product.mean()) >= MIN_PRODUCT_SHARE

    def read(self, now: np.ndarray) -> Reading:
        like_product = (now @ self.products.T).max(1)
        like_empty = np.where(self._near, now @ self.empty.T, -1.0).max(1)
        best = np.maximum(like_product, like_empty)[self.product]
        return Reading(float((like_product - like_empty > PRODUCT_MARGIN)[self.product].mean()), float(best.mean()))
