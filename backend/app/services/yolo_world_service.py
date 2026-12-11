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


class YoloWorldVisionService(VisionService):
    name = "yolo_world"

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.classes = list(dict.fromkeys([*settings.vision_class_list, "person"]))
        # Detect a little below the reporting threshold so the watch tracker can
        # keep following objects whose confidence flickers between frames.
        self.track_confidence = max(0.05, settings.vision_confidence * 0.6)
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
        wanted = self.settings.vision_device
        if wanted != "auto":
            return wanted
        if torch.backends.mps.is_available():
            return "mps"
        if torch.cuda.is_available():
            return "cuda"
        return "cpu"

    # --- inference ----------------------------------------------------------
    def _predict(self, image: bytes) -> list[DetectedObject]:
        self.load()
        if self._model is None:
            raise RuntimeError(self.error or "YOLO-World is not available")
        with Image.open(io.BytesIO(image)) as img:
            rgb = img.convert("RGB")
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
            name = str(result.names[int(cls)])
            detections.append(
                DetectedObject(
                    name=name,
                    category=CATEGORIES.get(name, "object"),
                    confidence=round(float(conf), 4),
                    bounding_box=BoundingBox(x=x1, y=y1, width=x2 - x1, height=y2 - y1),
                    source="vision",
                )
            )
        return detections

    async def detect_objects(self, image: bytes) -> list[DetectedObject]:
        return await asyncio.to_thread(self._predict, image)

    async def describe_scene(self, image: bytes) -> str | None:
        return None  # YOLO only localizes; Claude enrichment adds scene wording.
