"""Watch-mode change detection, driven by a scripted fake detector."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.factory import create_app
from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject
from app.services.vision_service import VisionService
from app.services.watch_service import Tracked, diff_scene
from tests.conftest import make_settings

Img = Callable[..., bytes]


class ScriptedVision(VisionService):
    """Returns whatever detections the test sets; counts how often it ran."""

    name = "scripted"

    def __init__(self) -> None:
        self.detections: list[DetectedObject] = []
        self.calls = 0
        self.report_confidence = 0.3

    async def detect_objects(self, image: bytes) -> list[DetectedObject]:
        self.calls += 1
        return list(self.detections)

    async def describe_scene(self, image: bytes) -> str | None:
        return None


def det(name: str, x: float, y: float, conf: float = 0.8) -> DetectedObject:
    return DetectedObject(
        name=name, confidence=conf, bounding_box=BoundingBox(x=x, y=y, width=0.15, height=0.15)
    )


@pytest.fixture
def watch_env(tmp_path: Path) -> Iterator[tuple[TestClient, ScriptedVision]]:
    app = create_app(make_settings(tmp_path, watch_settle_seconds=0))
    vision = ScriptedVision()
    container = app.state.container
    container.vision = vision
    container.watch.vision = vision
    with TestClient(app) as c:
        yield c, vision


def send(client: TestClient, image: bytes, location: str = "Desk") -> dict:
    res = client.post(
        "/api/watch/frame",
        files={"image": ("f.jpg", image, "image/jpeg")},
        data={"device_id": "phone-1", "location_name": location},
    )
    assert res.status_code == 200, res.text
    return res.json()


def test_baseline_then_still_frames_store_nothing(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    vision.detections = [det("wallet", 0.1, 0.6), det("laptop", 0.4, 0.3)]

    first = send(client, make_image(box=(20, 140)))
    assert first["phase"] == "baseline" and first["stored"] is True
    assert {c["kind"] for c in first["changes"]} == {"appeared"}
    assert first["frame"]["metadata"]["trigger"] == "baseline"
    obs = {o["object_name"]: o for o in first["frame"]["observations"]}
    assert obs["wallet"]["source"] == "vision"
    assert obs["wallet"]["location_description"].startswith("Desk · ")

    for _ in range(3):  # identical frames: no motion, no detector calls, nothing stored
        r = send(client, make_image(box=(20, 140)))
        assert r["phase"] == "idle" and not r["analyzed"] and not r["stored"]
    assert vision.calls == 1
    assert client.get("/api/stats").json()["frames"] == 1


def test_move_is_detected_after_scene_settles(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    vision.detections = [det("wallet", 0.1, 0.6)]
    send(client, make_image(box=(20, 140)))

    vision.detections = [det("wallet", 0.7, 0.2)]  # wallet now top right
    moving = send(client, make_image(box=(230, 30)))
    assert moving["phase"] == "motion" and not moving["analyzed"]

    settled = send(client, make_image(box=(230, 30)))
    assert settled["analyzed"] and settled["stored"]
    change = settled["changes"][0]
    assert change["kind"] == "moved"
    assert change["previous_location"] == "lower left of the frame"
    assert change["location"] == "upper right of the frame"

    search = client.post("/api/search", json={"query": "where is my wallet"}).json()
    assert search["found"] and "upper right" in search["location"]
    assert len(search["related_observations"]) == 1  # the baseline sighting is kept as history


def test_motion_that_returns_to_same_scene_is_ignored(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    vision.detections = [det("mug", 0.5, 0.5)]
    send(client, make_image(box=(20, 140)))
    assert send(client, make_image(box=(200, 100)))["phase"] == "motion"  # hand passes through
    back = send(client, make_image(box=(20, 140)))
    assert back["phase"] in ("motion", "idle")
    final = send(client, make_image(box=(20, 140)))
    assert final["phase"] == "idle" and not final["stored"]
    assert vision.calls == 1


def test_people_are_never_stored(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    vision.detections = [det("person", 0.3, 0.1), det("keys", 0.6, 0.7)]
    first = send(client, make_image(box=(20, 140)))
    assert first["person_present"] is True
    assert [o["object_name"] for o in first["frame"]["observations"]] == ["keys"]
    assert client.post("/api/search", json={"query": "person"}).json()["found"] is False


def test_reset_starts_a_new_baseline(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    vision.detections = [det("book", 0.2, 0.2)]
    send(client, make_image(box=(20, 140)))
    assert client.get("/api/watch/status", params={"device_id": "phone-1"}).json()["active"]
    assert client.delete("/api/watch/state", params={"device_id": "phone-1"}).status_code == 204
    assert send(client, make_image(box=(20, 140)))["phase"] == "baseline"


# --- pure diff logic ---------------------------------------------------------

def tracked(name: str, x: float, y: float) -> Tracked:
    return Tracked(name, BoundingBox(x=x, y=y, width=0.15, height=0.15), 0.8, "somewhere")


def test_diff_small_jitter_is_not_a_move() -> None:
    d = diff_scene([tracked("pen", 0.5, 0.5)], [det("pen", 0.51, 0.505)],
                   min_confidence=lambda _: 0.3, move_threshold=0.08, person_present=False)
    assert d.changed == [] and d.disappeared == [] and len(d.scene) == 1


def test_diff_disappearance_is_suppressed_while_person_present() -> None:
    scene = [tracked("wallet", 0.1, 0.6)]
    occluded = diff_scene(scene, [], min_confidence=lambda _: 0.3, move_threshold=0.08, person_present=True)
    assert occluded.disappeared == [] and len(occluded.scene) == 1
    gone = diff_scene(scene, [], min_confidence=lambda _: 0.3, move_threshold=0.08, person_present=False)
    assert [e.kind for e in gone.disappeared] == ["disappeared"] and gone.scene == []


def test_diff_weak_new_detections_are_ignored() -> None:
    d = diff_scene([], [det("keys", 0.3, 0.3, conf=0.1)],
                   min_confidence=lambda _: 0.3, move_threshold=0.08, person_present=False)
    assert d.changed == [] and d.scene == []


def test_diff_two_objects_with_same_name() -> None:
    scene = [tracked("mug", 0.1, 0.1), tracked("mug", 0.7, 0.7)]
    d = diff_scene(scene, [det("mug", 0.1, 0.1), det("mug", 0.7, 0.1)],
                   min_confidence=lambda _: 0.3, move_threshold=0.08, person_present=False)
    assert [e.kind for _, e in d.changed] == ["moved"]
    assert len(d.scene) == 2


def _scene(small: tuple[int, int] | None = None, shift: int = 0) -> bytes:
    """Textured 640x480 scene; optional 20x16 light item (an AirPods case at this scale)."""
    import io

    from PIL import Image, ImageDraw

    img = Image.new("RGB", (640, 480), (80, 80, 80))
    draw = ImageDraw.Draw(img)
    for i in range(0, 640, 40):  # desk texture with strong edges
        draw.rectangle([i + shift, 0, i + 18 + shift, 480], fill=(120, 110, 100))
    if small:
        draw.rectangle([small[0], small[1], small[0] + 20, small[1] + 16], fill=(245, 245, 245))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=92)
    return buf.getvalue()


def test_small_item_without_visible_motion_is_analyzed(watch_env) -> None:
    """An item set down between two frames: too small to count as motion,
    but the scene differs from the last analysis, so it settles and is analyzed."""
    client, vision = watch_env
    send(client, _scene())  # baseline
    calls = vision.calls
    r = send(client, _scene(small=(300, 300)))
    assert r["phase"] == "settling" and not r["analyzed"]
    vision.detections = [det("airpods", 0.47, 0.62, conf=0.5)]
    r = send(client, _scene(small=(300, 300)))
    assert r["analyzed"] and r["stored"] and vision.calls == calls + 1
    assert [c["kind"] for c in r["changes"]] == ["appeared"]


def test_camera_wobble_is_not_motion(watch_env) -> None:
    client, vision = watch_env
    send(client, _scene())
    r = send(client, _scene(shift=1))
    assert r["phase"] != "motion"


def test_weak_detections_on_a_person_are_ignored_when_enabled(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    client.app.state.container.watch.settings.watch_held_min_confidence = 0.4
    person = DetectedObject(
        name="person", confidence=0.9, bounding_box=BoundingBox(x=0.0, y=0.0, width=0.6, height=1.0)
    )
    vision.detections = [person, det("airpods", 0.2, 0.4, conf=0.32), det("mug", 0.2, 0.6, conf=0.7)]
    r = send(client, make_image(box=(20, 140)))
    names = {c["object_name"] for c in r["changes"]}
    assert names == {"mug"}  # weak "airpods" on the person's hand dropped; confident mug kept


def test_held_items_are_recorded_by_default(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    person = DetectedObject(
        name="person", confidence=0.9, bounding_box=BoundingBox(x=0.0, y=0.0, width=0.8, height=1.0)
    )
    vision.detections = [person, det("wallet", 0.3, 0.4, conf=0.31)]
    r = send(client, make_image(box=(20, 140)))
    assert {c["object_name"] for c in r["changes"]} == {"wallet"}


def _send_as(client: TestClient, image: bytes, device: str, name: str, location: str) -> dict:
    res = client.post(
        "/api/watch/frame",
        files={"image": ("f.jpg", image, "image/jpeg")},
        data={"device_id": device, "camera_name": name, "location_name": location},
    )
    assert res.status_code == 200, res.text
    return res.json()


def test_multiple_cameras_feed_one_memory(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    vision.detections = [det("keys", 0.1, 0.6)]
    _send_as(client, make_image(box=(20, 140)), "cam-kitchen", "Kitchen phone", "Kitchen counter")
    vision.detections = [det("wallet", 0.6, 0.2)]
    _send_as(client, make_image(box=(200, 20)), "cam-hall", "Hall phone", "Hallway shelf")

    cams = client.get("/api/watch/cameras").json()
    by_id = {c["device_id"]: c for c in cams["cameras"]}
    assert set(by_id) == {"cam-kitchen", "cam-hall"}
    assert by_id["cam-kitchen"]["name"] == "Kitchen phone" and by_id["cam-kitchen"]["online"]
    assert by_id["cam-hall"]["changes_stored"] == 1 and by_id["cam-hall"]["has_preview"]
    assert [o["name"] for o in by_id["cam-hall"]["scene"]] == ["wallet"]

    # Both cameras write into the same memories and search.
    keys = client.post("/api/search", json={"query": "where are my keys"}).json()
    wallet = client.post("/api/search", json={"query": "where is my wallet"}).json()
    assert keys["found"] and keys["location"].startswith("Kitchen counter")
    assert wallet["found"] and wallet["location"].startswith("Hallway shelf")
    assert client.get("/api/memories").json()["total"] == 2

    img = client.get("/api/watch/cameras/cam-hall/preview")
    assert img.status_code == 200 and img.headers["content-type"] == "image/jpeg"
    assert client.get("/api/watch/cameras/nope/preview").status_code == 404

    assert client.delete("/api/watch/cameras/cam-hall").status_code == 204
    assert [c["device_id"] for c in client.get("/api/watch/cameras").json()["cameras"]] == ["cam-kitchen"]
    assert client.get("/api/memories").json()["total"] == 2  # memories kept


def test_rebaseline_keeps_camera_listed(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    vision.detections = [det("keys", 0.1, 0.6)]
    _send_as(client, make_image(box=(20, 140)), "cam-1", "Desk phone", "Desk")
    assert client.delete("/api/watch/state", params={"device_id": "cam-1"}).status_code == 204
    cam = client.get("/api/watch/cameras").json()["cameras"][0]
    assert cam["name"] == "Desk phone" and cam["scene"] == []


def test_camera_registry_is_bounded(watch_env, make_image: Img, monkeypatch) -> None:
    import app.services.watch_service as ws

    client, vision = watch_env
    monkeypatch.setattr(ws, "MAX_DEVICES", 3)
    for i in range(5):
        _send_as(client, make_image(box=(20, 140)), f"cam-{i}", f"Cam {i}", "Desk")
    ids = {c["device_id"] for c in client.get("/api/watch/cameras").json()["cameras"]}
    assert ids == {"cam-2", "cam-3", "cam-4"}  # the oldest two were dropped


def test_live_view_blurs_people_and_flags_viewer(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    vision.detections = [det("wallet", 0.1, 0.6)]
    assert client.get("/api/watch/cameras/phone-1/live").status_code == 404  # nothing yet
    first = send(client, make_image(box=(20, 140)))
    assert first["live_viewer"] is False

    calls = vision.calls
    vision.detections = [DetectedObject(name="person", confidence=0.9,
                                        bounding_box=BoundingBox(x=0.0, y=0.0, width=0.5, height=1.0))]
    res = client.get("/api/watch/cameras/phone-1/live")
    assert res.status_code == 200 and res.headers["content-type"] == "image/jpeg"
    assert vision.calls == calls + 1  # person detection ran for the live frame
    client.get("/api/watch/cameras/phone-1/live")
    assert vision.calls == calls + 1  # same frame: cached, no second detection

    import io

    from PIL import Image

    with Image.open(io.BytesIO(res.content)) as img:
        left = img.crop((0, 0, img.width // 2, img.height)).convert("L")
        assert left.getextrema()[1] - left.getextrema()[0] < 200  # person half is blurred, not crisp

    vision.detections = [det("wallet", 0.1, 0.6)]
    assert send(client, make_image(box=(20, 140)))["live_viewer"] is True  # phone is told to speed up


def test_live_view_fails_closed_when_detection_breaks(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    send(client, make_image(box=(20, 140)))

    async def boom(image: bytes):
        raise RuntimeError("no detector")

    vision.detect_objects = boom
    assert client.get("/api/watch/cameras/phone-1/live").status_code == 404  # never unblurred


def _ask(client: TestClient, q: str) -> dict:
    return client.post("/api/search", json={"query": q}).json()


def test_search_says_item_is_still_in_view(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    vision.detections = [det("wallet", 0.1, 0.6)]
    send(client, make_image(box=(20, 140)))
    body = _ask(client, "where is my wallet")
    assert body["camera"]["device_id"] == "phone-1" and body["camera"]["online"] is True
    assert body["camera"]["still_in_view"] is True
    assert "still sees it there right now" in body["answer"]


def test_search_says_item_is_gone_after_camera_looked_again(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    vision.detections = [det("wallet", 0.1, 0.6), det("laptop", 0.5, 0.3)]
    send(client, make_image(box=(20, 140)))
    vision.detections = [det("laptop", 0.5, 0.3)]  # wallet taken away
    send(client, make_image(box=(230, 30)))
    send(client, make_image(box=(230, 30)))  # first miss
    send(client, make_image(box=(230, 30)))  # confirmed gone
    body = _ask(client, "where is my wallet")
    assert body["found"] is True  # last sighting is still reported...
    assert body["camera"]["still_in_view"] is False  # ...with the honest caveat
    assert "may have been moved" in body["answer"]


def test_search_without_camera_info_for_manual_capture(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    vision.detections = []
    r = client.post(
        "/api/camera/capture",
        files={"image": ("m.jpg", make_image(box=(60, 60)), "image/jpeg")},
        data={"object_label": "keys", "location_name": "Desk"},
    )
    assert r.status_code == 201
    body = _ask(client, "where are my keys")
    assert body["found"] is True and body["camera"] is None


def test_memories_can_be_filtered_by_camera(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    vision.detections = [det("wallet", 0.1, 0.6)]
    _send_as(client, make_image(box=(20, 140)), "cam-a", "Kitchen phone", "Kitchen")
    _send_as(client, make_image(box=(20, 140)), "cam-b", "Hall CCTV", "Hallway")
    vision.detections = []
    client.post(
        "/api/camera/capture",
        files={"image": ("m.jpg", make_image(box=(60, 60)), "image/jpeg")},
        data={"object_label": "keys", "location_name": "Desk"},
    )

    def ids(device: str | None) -> tuple[int, list[str | None]]:
        q = f"?device={device}" if device else ""
        page = client.get(f"/api/memories{q}").json()
        return page["total"], [m["metadata"].get("device_id") for m in page["items"]]

    assert ids(None)[0] == 3
    assert ids("cam-a") == (1, ["cam-a"])
    assert ids("manual") == (1, [None])

    sources = {s["device_id"]: s for s in client.get("/api/memories/sources").json()}
    assert sources["cam-a"]["name"] == "Kitchen phone" and sources["cam-a"]["frames"] == 1
    assert sources["cam-b"]["name"] == "Hall CCTV"
    assert sources[None]["frames"] == 1  # manual captures
    assert client.get("/api/memories?device=bad id!").status_code == 422


def test_alerts_for_watched_item_disappearing(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    assert client.put("/api/alerts/rules/Wallet").status_code == 204
    assert client.get("/api/alerts/rules").json() == ["wallet"]

    vision.detections = [det("wallet", 0.1, 0.6), det("laptop", 0.5, 0.3)]
    send(client, make_image(box=(20, 140)))
    cursor = client.get("/api/alerts/events").json()["cursor"]  # baseline: no replay
    assert cursor is not None

    vision.detections = [det("laptop", 0.5, 0.3)]  # wallet taken
    send(client, make_image(box=(230, 30)))
    send(client, make_image(box=(230, 30)))  # first miss
    send(client, make_image(box=(230, 30)))  # confirmed gone
    feed = client.get("/api/alerts/events", params={"since": cursor}).json()
    assert [(e["object_name"], e["kind"]) for e in feed["events"]] == [("wallet", "disappeared")]
    assert feed["events"][0]["location_name"] == "Desk"
    # Polling again from the new cursor returns nothing new.
    assert client.get("/api/alerts/events", params={"since": feed["cursor"]}).json()["events"] == []

    assert client.delete("/api/alerts/rules/wallet").status_code == 204
    assert client.get("/api/alerts/rules").json() == []



def test_one_missed_detection_is_not_a_disappearance(watch_env, make_image: Img) -> None:
    client, vision = watch_env
    vision.detections = [det("wallet", 0.1, 0.6), det("laptop", 0.5, 0.3)]
    send(client, make_image(box=(20, 140)))
    vision.detections = [det("laptop", 0.5, 0.3)]  # detector misses the wallet once
    send(client, make_image(box=(230, 30)))
    r = send(client, make_image(box=(230, 30)))
    assert r["analyzed"] and not any(c["kind"] == "disappeared" for c in r["changes"])
    assert "wallet" in {o["name"] for o in r["scene"]}  # still tracked, pending
    vision.detections = [det("wallet", 0.1, 0.6), det("laptop", 0.5, 0.3)]  # seen again
    r = send(client, make_image(box=(230, 30)))
    assert r["analyzed"] and r["changes"] == []  # no "disappeared" and no "appeared"


def test_label_flip_on_same_box_is_not_a_change() -> None:
    scene = [Tracked("phone", BoundingBox(x=0.3, y=0.3, width=0.2, height=0.3), 0.6, "center")]
    flipped = [DetectedObject(name="remote control", confidence=0.5,
                              bounding_box=BoundingBox(x=0.31, y=0.3, width=0.2, height=0.3))]
    d = diff_scene(scene, flipped, min_confidence=lambda n: 0.3, move_threshold=0.1,
                   person_present=False, confirm_misses=2)
    assert d.changed == [] and d.disappeared == []
    assert [t.name for t in d.scene] == ["phone"]  # keeps the more confident name


def test_live_frames_stream_to_viewer(watch_env, make_image: Img) -> None:
    import asyncio

    client, vision = watch_env
    vision.detections = [det("laptop", 0.5, 0.3)]
    form = {"device_id": "phone-1"}

    def live_frame(box):
        img = make_image(box=box)
        return client.post("/api/watch/live-frame", files={"image": ("f.jpg", img, "image/jpeg")}, data=form)

    assert client.post("/api/watch/live-frame", files={"image": ("f.jpg", make_image(box=(20, 20)), "image/jpeg")},
                       data={"device_id": "unknown"}).json() == {"live_viewer": False}  # not watching: ignored
    send(client, make_image(box=(20, 140)))
    assert live_frame((30, 30)).json() == {"live_viewer": False}  # nobody watching yet
    assert client.get("/api/watch/cameras/nope/stream").status_code == 404

    watch = client.app.state.container.watch
    user = next(iter(watch._devices))[0]

    async def two_frames() -> list[bytes]:
        gen = watch.stream(user, "phone-1")
        first = await gen.__anext__()  # current frame right away
        assert watch.live_frame(user, "phone-1", validate(make_image(box=(60, 60))))  # viewer now active
        second = await asyncio.wait_for(gen.__anext__(), 2)  # pushed as soon as it arrives
        await gen.aclose()
        return [first, second]

    first, second = asyncio.run(two_frames())
    assert first != second and second[:2] == b"\xff\xd8"


def validate(data: bytes):
    from app.utils.image_processing import validate_image

    return validate_image(data, 10_000_000)
