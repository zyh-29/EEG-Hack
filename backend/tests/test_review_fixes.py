"""Regression tests for issues found in code review."""

from __future__ import annotations

import io

from PIL import Image

from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject
from app.services.memory_service import MemoryService
from app.services.text_matcher import TextMatcher
from app.utils.image_processing import validate_image
from tests.test_watch import ScriptedVision, det, send, watch_env  # noqa: F401


def _jpeg_with_orientation(w: int, h: int, orientation: int) -> bytes:
    img = Image.new("RGB", (w, h), "white")
    exif = Image.Exif()
    exif[0x0112] = orientation
    out = io.BytesIO()
    img.save(out, format="JPEG", exif=exif.tobytes())
    return out.getvalue()


def test_exif_rotation_is_baked_in_before_detection() -> None:
    v = validate_image(_jpeg_with_orientation(400, 200, 6), 10_000_000)
    assert (v.width, v.height) == (200, 400)  # now upright portrait
    with Image.open(io.BytesIO(v.data)) as img:
        assert img.size == (200, 400)
        assert img.getexif().get(0x0112, 1) in (None, 1)  # detector and blur agree


def test_unrotated_images_are_untouched() -> None:
    data = _jpeg_with_orientation(400, 200, 1)
    assert validate_image(data, 10_000_000).data == data


def test_only_confident_non_wearable_items_stay_sharp() -> None:
    vision = ScriptedVision()
    box = BoundingBox(x=0.1, y=0.1, width=0.2, height=0.2)
    objects = [
        DetectedObject(name="wallet", confidence=0.8, bounding_box=box),
        DetectedObject(name="phone", confidence=0.05, bounding_box=box),  # too weak
        DetectedObject(name="glasses", confidence=0.9, bounding_box=box),  # worn on the face
    ]
    assert vision.sharp_boxes(objects) == [box]


def test_registry_cap_never_evicts_other_users(watch_env, monkeypatch) -> None:  # noqa: F811
    import app.services.watch_service as ws

    client, _ = watch_env
    watch = client.app.state.container.watch
    monkeypatch.setattr(ws, "MAX_DEVICES", 2)
    watch._state("user-b", "b-cam")
    for i in range(5):
        watch._state("user-a", f"a-{i}")
    assert ("user-b", "b-cam") in watch._devices
    assert sum(1 for k in watch._devices if k[0] == "user-a") == 2


def test_reset_during_analysis_discards_stale_result(watch_env, make_image) -> None:  # noqa: F811
    client, vision = watch_env
    watch = client.app.state.container.watch
    vision.detections = [det("wallet", 0.1, 0.6)]
    send(client, make_image(box=(20, 140)))
    key = next(iter(watch._devices))
    state = watch._devices[key]
    lock = state.lock

    original = vision.detect_objects

    async def detect_then_reset(image: bytes):
        watch.reset(*key)  # user presses Reset while the detector runs
        return await original(image)

    vision.detections = [det("wallet", 0.7, 0.2)]
    assert send(client, make_image(box=(230, 30)))["phase"] == "motion"
    vision.detect_objects = detect_then_reset
    calls = vision.calls
    r = send(client, make_image(box=(230, 30)))  # settled: analysis runs, reset hits mid-way
    assert vision.calls == calls + 1
    assert r["stored"] is False
    assert watch._devices[key] is state and state.lock is lock  # same object, same lock
    assert state.scene == []  # stale scene not written back


def test_detector_failure_backs_off(watch_env, make_image) -> None:  # noqa: F811
    client, vision = watch_env
    vision.detections = [det("wallet", 0.1, 0.6)]
    send(client, make_image(box=(20, 140)))

    async def boom(image: bytes):
        vision.calls += 1
        raise RuntimeError("gpu fell over")

    vision.detect_objects = boom
    before = vision.calls
    for _ in range(6):
        send(client, make_image(box=(30, 140)))  # small change, stays put
    assert vision.calls - before <= 1


def test_matcher_with_one_distinct_name_does_not_crash() -> None:
    m = TextMatcher()
    m.status = "ready"  # model never touched for < 2 distinct names
    assert m.match(["phone"], ["phone", "phone"]) == []


def test_colour_words_are_not_aliases() -> None:
    mem = MemoryService.__new__(MemoryService)
    MemoryService.__init__(mem, *([None] * 0), **_memory_kwargs())
    assert "white" not in mem.alias_tokens["airpods"]
    assert "earbud" in mem.alias_tokens["airpods"]


def _memory_kwargs():
    import inspect

    params = inspect.signature(MemoryService.__init__).parameters
    kwargs = {n: None for n, p in params.items() if n != "self" and p.default is inspect.Parameter.empty}
    kwargs["aliases"] = {"airpods": ["white airpods case", "wireless earbuds"]}
    return kwargs



def test_half_hidden_people_are_blurred_and_own_glasses_are_not_sharp() -> None:
    vision = ScriptedVision()
    box = BoundingBox(x=0.1, y=0.1, width=0.2, height=0.2)
    behind = DetectedObject(name="person", confidence=0.22, bounding_box=box)
    assert vision.people([behind]) == [] and vision.blur_boxes([behind]) == [box]
    assert vision.sharp_boxes([DetectedObject(name="my glasses", confidence=0.9, bounding_box=box)]) == []


def test_manual_picture_is_not_kept_when_people_cannot_be_checked(tmp_path, make_image) -> None:
    from fastapi.testclient import TestClient

    from app.factory import create_app
    from tests.conftest import make_settings

    app = create_app(make_settings(tmp_path, privacy_blur_people=True))
    with TestClient(app) as client:

        async def broken(*a, **k):
            raise RuntimeError("detector crashed")

        app.state.container.vision.analyze_frame = broken
        r = client.post("/api/camera/capture", files={"image": ("f.jpg", make_image(), "image/jpeg")})
        assert r.status_code >= 400 and "not saved" in r.json()["detail"]
        assert client.get("/api/memories").json()["total"] == 0
