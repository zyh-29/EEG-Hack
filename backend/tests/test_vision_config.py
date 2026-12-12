"""Privacy blur, alias merging and per-item threshold parsing."""

from __future__ import annotations

import io

from PIL import Image

from app.core.config import Settings
from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject
from app.services.yolo_world_service import merge_aliases
from app.utils.image_processing import blur_regions, validate_image


def _noisy_jpeg() -> bytes:
    img = Image.effect_noise((200, 100), 80).convert("RGB")
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=95)
    return buf.getvalue()


def _var(img: Image.Image, box: tuple[int, int, int, int]) -> float:
    px = list(img.crop(box).convert("L").tobytes())
    mean = sum(px) / len(px)
    return sum((p - mean) ** 2 for p in px) / len(px)


def test_blur_regions_only_blurs_inside_box() -> None:
    image = validate_image(_noisy_jpeg(), 10_000_000)
    out = blur_regions(image, [BoundingBox(x=0.0, y=0.0, width=0.4, height=1.0)], padding=0)
    before = Image.open(io.BytesIO(image.data))
    after = Image.open(io.BytesIO(out.data))
    assert after.size == before.size
    assert _var(after, (5, 5, 70, 95)) < _var(before, (5, 5, 70, 95)) * 0.2  # person area smoothed
    assert _var(after, (130, 5, 195, 95)) > _var(before, (130, 5, 195, 95)) * 0.6  # rest intact


def test_blur_regions_no_boxes_returns_original() -> None:
    image = validate_image(_noisy_jpeg(), 10_000_000)
    assert blur_regions(image, []) is image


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


def test_blur_keeps_detected_objects_sharp() -> None:
    image = validate_image(_noisy_jpeg(), 10_000_000)
    person = BoundingBox(x=0.0, y=0.0, width=0.6, height=1.0)
    phone = BoundingBox(x=0.1, y=0.55, width=0.25, height=0.4)  # held in the person's hand
    out = blur_regions(image, [person], padding=0, keep=[phone])
    before = Image.open(io.BytesIO(image.data))
    after = Image.open(io.BytesIO(out.data))
    assert _var(after, (25, 58, 65, 92)) > _var(before, (25, 58, 65, 92)) * 0.6  # phone sharp
    assert _var(after, (80, 5, 115, 95)) < _var(before, (80, 5, 115, 95)) * 0.2  # rest of person blurred


def test_enrolled_items_extend_detector_vocabulary() -> None:
    from app.services.yolo_world_service import YoloWorldVisionService

    v = YoloWorldVisionService(Settings(_env_file=None, vision_classes="phone,airpods=airpods case"))
    assert v.add_classes(["Keyboard", "phone", "airpods case", " keyboard "]) == ["keyboard"]
    assert "keyboard" in v.classes and v.prompt_to_name["keyboard"] == "keyboard"
    assert v.add_classes(["keyboard"]) == []  # idempotent


def test_a_face_is_never_left_sharp_by_an_item_found_on_it() -> None:
    image = validate_image(_noisy_jpeg(), 10_000_000)
    person = BoundingBox(x=0.0, y=0.0, width=1.0, height=1.0)
    on_face = BoundingBox(x=0.3, y=0.1, width=0.4, height=0.2)
    out = blur_regions(image, [person], padding=0, keep=[on_face])
    before, after = Image.open(io.BytesIO(image.data)), Image.open(io.BytesIO(out.data))
    w, h = before.size
    spot = (int(0.35 * w), int(0.12 * h), int(0.65 * w), int(0.28 * h))
    assert _var(after, spot) < _var(before, spot) * 0.2
