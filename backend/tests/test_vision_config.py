"""Alias merging and per-item threshold parsing."""

from __future__ import annotations

from app.core.config import Settings
from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject
from app.services.yolo_world_service import merge_aliases


def _det(name: str, conf: float, x: float) -> DetectedObject:
    return DetectedObject(
        name=name, confidence=conf, source="vision",
        bounding_box=BoundingBox(x=x, y=0.4, width=0.1, height=0.1),
    )


def test_merge_aliases_keeps_best_box_per_item() -> None:
    merged = merge_aliases([_det("airpods", 0.2, 0.5), _det("airpods", 0.4, 0.51), _det("airpods", 0.3, 0.1)])
    assert sorted(round(d.confidence, 1) for d in merged) == [0.3, 0.4]  # overlap dropped, far one kept


def test_vision_prompts_and_thresholds_parse() -> None:
    s = Settings(
        _env_file=None,
        vision_classes="AirPods=airpods case| earbuds case ,keys,,wallet=",
        vision_class_thresholds="airpods=0.1,keys=oops,wallet=5",
    )
    assert s.vision_prompts == {
        "airpods": ["airpods", "airpods case", "earbuds case"],
        "keys": ["keys"],
        "wallet": ["wallet"],
    }
    assert s.vision_thresholds == {"airpods": 0.1, "wallet": 0.99}


def test_enrolled_items_extend_detector_vocabulary() -> None:
    from app.services.yolo_world_service import YoloWorldVisionService

    v = YoloWorldVisionService(Settings(_env_file=None, vision_classes="phone,airpods=airpods case"))
    assert v.add_classes(["Keyboard", "phone", "airpods case", " keyboard "]) == ["keyboard"]
    assert "keyboard" in v.classes and v.prompt_to_name["keyboard"] == "keyboard"
    assert v.add_classes(["keyboard"]) == []  # idempotent
