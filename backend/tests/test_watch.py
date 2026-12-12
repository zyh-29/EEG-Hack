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


def post_frame(client, image, device="phone-a", **metadata):
    return client.post("/api/watch/frame", files={"image": ("frame.jpg", image, "image/jpeg")},
                       data={"device_id": device, **metadata})


def test_spatial_provenance_through_motion_idle_and_storage(watch_env, make_image):
    client, vision = watch_env
    vision.detections = [det("book", 0.2, 0.3)]
    meta = dict(capture_session_id="run-a", environment_id="table", camera_role="camera_a",
                captured_at="2025-01-01T07:00:00+02:00", screen_angle_deg=90)
    image = make_image(size=(240, 320), box=(20, 20))
    baseline = post_frame(client, image, frame_sequence=105, **meta).json()
    src = baseline["latest_analyzed"]
    assert src == baseline["latest_received"] == baseline["latest_stored"]
    assert src["captured_at"] == "2025-01-01T05:00:00Z" and src["received_at"] != src["captured_at"]
    assert (src["frame_width"], src["frame_height"]) == (240, 320)
    assert src["calibration_ref"] is None and src["calibration_status"] == "uncalibrated"
    assert baseline["spatial_observations"][0]["source"] == src
    assert baseline["scene"][0]["source"] == src
    stored = client.get(f"/api/memories/{baseline['frame']['id']}").json()
    assert stored["metadata"]["frame_source"] == src
    assert stored["observations"][0]["frame_id"] == stored["id"]
    cached = post_frame(client, image, frame_sequence=106, **meta).json()
    assert cached["latest_received"]["frame_sequence"] == 106
    assert cached["latest_analyzed"] == cached["latest_stored"] == src
    assert not cached["analyzed"] and cached["spatial_observations"] == baseline["spatial_observations"]
    # A tracker may retain a box through occlusion. A measurement must never do so.
    moved = make_image(size=(240, 320), box=(150, 200))
    post_frame(client, moved, frame_sequence=107, **meta)
    vision.detections = [det("person", .5, .5)]
    occluded = post_frame(client, moved, frame_sequence=108, **meta).json()
    assert occluded["analyzed"] and not occluded["stored"] and occluded["spatial_observations"] == []
    assert occluded["scene"][0]["source"] == src and occluded["latest_stored"] == src
    assert occluded["latest_analyzed"]["frame_sequence"] == 108
    path = "/api/watch/cameras/phone-a/preview"
    assert client.get(path, params={"source_received_at": src["received_at"]}).status_code == 409
    assert client.get(path, params={"source_received_at": occluded["latest_analyzed"]["received_at"]}).status_code == 200
    client.post("/api/watch/live-frame", files={"image": ("live.jpg", image)}, data={"device_id": "phone-a"})
    card = client.get("/api/watch/cameras").json()["cameras"][0]
    assert card["latest_received"] == occluded["latest_analyzed"] and card["frames_received"] == 4


def test_admission_order_roles_and_legacy(watch_env, make_image):
    client, _ = watch_env
    img = make_image()
    meta = dict(environment_id="demo", camera_role="camera_a")
    def post(session, seq, device="a", **override):
        return post_frame(client, img, device, capture_session_id=session, frame_sequence=seq, **(meta | override))
    assert post("run1", 8).status_code == 200
    assert post("run1", 8).status_code == post("run1", 7).status_code == 409
    assert post("s2", 1, "b").status_code == 409
    assert post("s2", 1, "b", environment_id="other").status_code == 200
    assert post("run2", 1).status_code == 200
    assert post("run1", 99).status_code == 409
    legacy = post_frame(client, img, "legacy").json()["latest_analyzed"]
    assert all(legacy[k] is None for k in ("capture_session_id", "frame_sequence", "captured_at", "camera_role"))
    assert legacy["received_at"] and legacy["frame_width"] == 320
    for fields in ({"frame_width": 12}, {"frame_sequence": 5}, {"captured_at": "2025-01-02T10:00:00"},
                   {"camera_role": "camera_b"}, {"camera_role": "x", "environment_id": "zone"}):
        assert post_frame(client, img, "invalid", **fields).status_code == 422
    cards = {c["device_id"]: c for c in client.get("/api/watch/cameras").json()["cameras"]}
    assert set(cards) == {"a", "b", "legacy"} and cards["a"]["frames_received"] == 2


def test_three_concurrent_cameras_busy_disconnect_and_reconnect(watch_env, make_image):
    import asyncio
    from datetime import UTC, datetime, timedelta
    from httpx import ASGITransport, AsyncClient

    client, vision = watch_env
    service = client.app.state.container.watch
    images = {s: make_image(size=(300 + i * 10, 250)) for i, s in enumerate("abc")}
    labels = {data: key for key, data in images.items()}

    async def scenario():
        entered, release = asyncio.Event(), asyncio.Event()

        async def slow_a(image):
            if image == images["a"]:
                entered.set()
                await release.wait()
            return [det(labels[image], .2, .3)]

        vision.detect_objects = slow_a
        async with AsyncClient(transport=ASGITransport(app=client.app), base_url="http://recall") as http:
            async def send_one(key, seq, session="run"):
                res = await http.post("/api/watch/frame", files={"image": ("f.jpg", images[key])},
                                      data={"device_id":key,"frame_sequence":str(seq),"capture_session_id":session,
                                            "camera_role":"camera_" + key, "environment_id":"table"})
                res.raise_for_status()
                return res.json()

            a = asyncio.create_task(send_one("a", 1))
            await asyncio.wait_for(entered.wait(), 2)
            try:
                b, c, busy = await asyncio.wait_for(asyncio.gather(
                    send_one("b", 1), send_one("c", 1), send_one("a", 2)), 3)
                assert busy["phase"] == "busy" and busy["latest_analyzed"] is None
                assert busy["latest_received"]["frame_sequence"] == 2
                assert [x["spatial_observations"][0]["label"] for x in (b, c)] == ["b", "c"]
            finally:
                release.set()
            done = await a
            assert done["latest_received"]["frame_sequence"] == 2
            assert done["latest_stored"]["frame_sequence"] == done["latest_analyzed"]["frame_sequence"] == 1
            assert done["spatial_observations"][0]["label"] == "a"
            await http.delete("/api/watch/state", params={"device_id":"b"})
            uid = str(client.app.state.settings.dev_user_id)
            service.live_state(uid, "b").last_seen = datetime.now(UTC) - timedelta(minutes=1)
            cards = {x["device_id"]: x for x in (await http.get("/api/watch/cameras")).json()["cameras"]}
            assert cards["b"]["analysis_stale"] and not cards["b"]["online"] and not cards["b"]["has_preview"]
            assert all(cards[k]["online"] and not cards[k]["analysis_stale"] for k in "ac")
            await asyncio.gather(send_one("a", 3), send_one("c", 2))
            back = await send_one("b", 1, "reconnected")
            assert back["analyzed"] and back["latest_analyzed"]["camera_role"] == "camera_b"
            assert len((await http.get("/api/watch/cameras")).json()["cameras"]) == 3

    asyncio.run(scenario())


def test_failed_baseline_is_visible_and_bounded(watch_env, make_image):
    client, vision = watch_env
    calls = []
    async def fail(image):
        calls.append(1)
        raise RuntimeError("scripted failure")
    vision.detect_objects = fail
    for seq in range(3):
        body = post_frame(client, make_image(), capture_session_id="run", frame_sequence=seq).json()
        assert body["analysis_error"] and body["latest_analyzed"] is None
        assert not body["spatial_observations"] and not body["stored"]
    assert len(calls) == 1
