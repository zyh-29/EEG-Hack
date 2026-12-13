"""YOLO-World open-vocabulary detector (VISION_MODE=yolo_world).

Runs locally (Apple Silicon GPU via MPS when available). The class list is
plain text, so tracking a new item is just adding it to VISION_CLASSES.
Heavy imports happen lazily so the rest of the app works without
requirements-vision.txt installed.
"""

from __future__ import annotations

import asyncio
import io
import logging
import threading
from typing import Any, Literal

from PIL import Image

from app.core.config import Settings
from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject
from app.services.vision_service import VisionService
from app.utils.spatial import iou

logger = logging.getLogger(__name__)

ModelStatus = Literal["not_loaded", "loading", "ready", "error"]

CATEGORIES: dict[str, str] = {
    **dict.fromkeys(
        ["phone", "laptop", "laptop charger", "charging cable", "tablet", "headphones",
         "earbuds", "airpods case", "remote control", "watch"],
        "electronics",
    ),
    **dict.fromkeys(
        ["wallet", "keys", "glasses", "sunglasses", "passport", "id card", "umbrella"],
        "personal_item",
    ),
    **dict.fromkeys(["water bottle", "mug", "backpack", "handbag"], "container"),
    **dict.fromkeys(["book", "notebook", "pen"], "stationery"),
    "person": "person",
}  # fmt: skip


def merge_aliases(detections: list[DetectedObject], overlap: float = 0.5) -> list[DetectedObject]:
    """Several prompts ("airpods", "earbuds case") can fire on the same object.

    Scores are independent sigmoids, so aliases don't compete; keep the most
    confident box per item and drop same-item boxes that overlap it.
    """
    kept: list[DetectedObject] = []
    for det in sorted(detections, key=lambda d: d.confidence, reverse=True):
        if det.bounding_box is None:
            continue
        if any(
            k.name == det.name and k.bounding_box and iou(k.bounding_box, det.bounding_box) > overlap
            for k in kept
        ):
            continue
        kept.append(det)
    return kept


class YoloWorldVisionService(VisionService):
    name = "yolo_world"

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        # Every prompt the model sees, mapped back to the item name we store.
        self.prompt_to_name: dict[str, str] = {"person": "person"}
        for name, prompts in settings.vision_prompts.items():
            for prompt in prompts:
                self.prompt_to_name.setdefault(prompt, name)
        self.classes = list(self.prompt_to_name)
        # Detect a little below the lowest reporting threshold so the watch tracker
        # can keep following objects whose confidence flickers between frames.
        lowest = min([settings.vision_confidence, *settings.vision_thresholds.values()])
        self.track_confidence = max(0.05, lowest * 0.6)
        self.status: ModelStatus = "not_loaded"
        self.error: str | None = None
        self.device = "cpu"
        self._model: Any = None
        self._lock = threading.Lock()

    # --- lifecycle --------------------------------------------------------
    def load(self) -> None:
        """Load weights + text embeddings. Safe to call repeatedly; ~10 s the first time."""
        with self._lock:
            if self._model is not None or self.status == "error":
                return
            self.status = "loading"
            try:
                import torch
                from ultralytics import YOLOWorld
            except ImportError as exc:
                self._fail(
                    "VISION_MODE=yolo_world needs the vision dependencies: "
                    f".venv/bin/pip install -r requirements-vision.txt ({exc})"
                )
                return
            try:
                self.device = self._pick_device(torch)
                models_dir = self.settings.vision_models_dir
                models_dir.mkdir(parents=True, exist_ok=True)
                model = YOLOWorld(str(models_dir / self.settings.vision_model))
                model.set_classes(self.classes)
                model.predict(Image.new("RGB", (320, 240)), device=self.device, verbose=False)
                self._model = model
                self.status = "ready"
                logger.info(
                    "YOLO-World ready on %s with %d classes", self.device, len(self.classes)
                )
            except Exception as exc:
                logger.exception("Failed to load YOLO-World")
                self._fail(f"Failed to load YOLO-World: {exc}")

    def _fail(self, message: str) -> None:
        self.status = "error"
        self.error = message
        logger.error(message)

    def _pick_device(self, torch: Any) -> str:
        from app.core.device import pick_device

        return pick_device(torch, self.settings.vision_device)

    def add_classes(self, names: list[str]) -> list[str]:
        """Add item names (e.g. enrolled "My items") to the detector's vocabulary,
        so it proposes boxes for them. Returns the names that were new."""
        new = [n for n in dict.fromkeys(" ".join(x.split()).lower() for x in names) if n and n not in self.prompt_to_name]
        if not new:
            return []
        with self._lock:
            for n in new:
                self.prompt_to_name[n] = n
            self.classes = list(self.prompt_to_name)
            if self._model is not None:
                self._model.set_classes(self.classes)
        logger.info("Detector vocabulary +%s (%d classes)", ", ".join(new), len(self.classes))
        return new

    # --- inference ----------------------------------------------------------
    def _predict(self, image: bytes, window: BoundingBox | None = None) -> list[DetectedObject]:
        self.load()
        if self._model is None:
            raise RuntimeError(self.error or "YOLO-World is not available")
        with Image.open(io.BytesIO(image)) as img:
            rgb = img.convert("RGB")
        if window is not None:
            w, h = rgb.size
            rgb = rgb.crop((round(window.x * w), round(window.y * h), round((window.x + window.width) * w), round((window.y + window.height) * h)))
        with self._lock:  # the model object is not thread-safe
            result = self._model.predict(
                rgb, device=self.device, conf=self.track_confidence, verbose=False
            )[0]
        detections: list[DetectedObject] = []
        for cls, conf, xyxyn in zip(
            result.boxes.cls.tolist(), result.boxes.conf.tolist(), result.boxes.xyxyn.tolist()
        ):
            x1, y1, x2, y2 = (min(1.0, max(0.0, v)) for v in xyxyn)
            if x2 - x1 <= 0.001 or y2 - y1 <= 0.001:
                continue
            if window is not None:
                x1, x2 = (window.x + v * window.width for v in (x1, x2))
                y1, y2 = (window.y + v * window.height for v in (y1, y2))
            prompt = str(result.names[int(cls)])
            name = self.prompt_to_name.get(prompt, prompt)
            detections.append(
                DetectedObject(
                    name=name,
                    category=CATEGORIES.get(name, "object"),
                    confidence=round(float(conf), 4),
                    bounding_box=BoundingBox(x=x1, y=y1, width=x2 - x1, height=y2 - y1),
                    source="vision",
                )
            )
        return merge_aliases(detections)

    async def detect_objects(self, image: bytes) -> list[DetectedObject]:
        return await asyncio.to_thread(self._predict, image)

    async def detect_window(self, image: bytes, window: BoundingBox) -> list[DetectedObject]:
        return await asyncio.to_thread(self._predict, image, window)

    async def describe_scene(self, image: bytes) -> str | None:
        return None  # YOLO only localizes; locations come from bounding boxes.
