"""Exact outlines of detected things (MobileSAM), for the 3D view only.

A detection is a box, and a box around a mug holds as much desk as mug. The
outline tells which pixels are the thing itself. That gives its true size and
angle, its color, and a picture of its top. Runs locally; nothing is stored.
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from app.core.device import pick_device

logger = logging.getLogger(__name__)

WEIGHTS = "mobile_sam.pt"  # 39 MB, Apache 2.0
MIN_FILL, MAX_FILL = 0.12, 0.999  # share of the box a believable outline covers
MAX_THINGS = 24


class Outliner:
    def __init__(self, models_dir: Path, device: str = "auto") -> None:
        self.path = models_dir / WEIGHTS
        self.wanted_device = device
        self.status = "not_loaded"  # not_loaded | ready | error
        self._model: Any = None
        self._lock = threading.Lock()

    def load(self) -> None:
        with self._lock:
            if self._model is not None or self.status == "error":
                return
            try:
                import torch
                from ultralytics import SAM

                self.device = pick_device(torch, self.wanted_device)
                self.path.parent.mkdir(parents=True, exist_ok=True)
                self._model = SAM(str(self.path))
                self.status = "ready"
                logger.info("Outline model ready on %s", self.device)
            except Exception:
                self.status = "error"  # the 3D view works without it, from boxes
                logger.exception("Outline model unavailable; the 3D view uses boxes instead")

    def outline(self, image: Image.Image, boxes: list) -> list[np.ndarray | None]:
        """One mask (image height x width, bool) per normalized box, or None."""
        out: list[np.ndarray | None] = [None] * len(boxes)
        if not boxes:
            return out
        self.load()
        if self._model is None:
            return out
        w, h = image.size
        boxes = boxes[:MAX_THINGS]
        corners = [[b.x * w, b.y * h, (b.x + b.width) * w, (b.y + b.height) * h] for b in boxes]
        with self._lock:
            found = self._model.predict(image, bboxes=corners, device=self.device, verbose=False)[0]
        if found.masks is None or len(found.masks.data) != len(corners):
            return out
        masks = found.masks.data.cpu().numpy() > 0.5
        for i, (mask, (x0, y0, x1, y1)) in enumerate(zip(masks, corners, strict=True)):
            inside = np.zeros_like(mask)
            inside[max(0, int(y0) - 3) : int(y1) + 4, max(0, int(x0) - 3) : int(x1) + 4] = True
            mask = mask & inside
            if MIN_FILL < mask.sum() / max((x1 - x0) * (y1 - y0), 1.0) < MAX_FILL:
                out[i] = mask
        return out
