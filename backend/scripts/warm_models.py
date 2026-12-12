"""Download and load every vision model once (used at Docker build time).

Run from backend/:  python scripts/warm_models.py
"""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import Settings  # noqa: E402
from app.services.item_recognizer import ItemRecognizer  # noqa: E402
from app.services.space.geometry_model import GeometryModel  # noqa: E402
from app.services.text_matcher import TextMatcher  # noqa: E402
from app.services.yolo_world_service import YoloWorldVisionService  # noqa: E402


def main() -> int:
    settings = Settings(_env_file=None)
    vision = YoloWorldVisionService(settings)
    vision.load()  # YOLO-World weights + CLIP text encoder
    matcher = TextMatcher()
    matcher.load()
    recognizer = ItemRecognizer(SimpleNamespace(items=None), settings.vision_device)
    recognizer.load()  # DINOv2 via torch.hub
    statuses = {"detector": vision.status, "search": matcher.status, "items": recognizer.status}
    if settings.space_3d:
        geometry = GeometryModel(settings.vision_models_dir, settings.vision_device)
        geometry.load()  # Depth Anything 3 (3D space page)
        statuses["3d"] = geometry.status
    print("Model warm-up:", statuses)
    return 0 if all(s == "ready" for s in statuses.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
