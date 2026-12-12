"""Inventory: levels, confirmation, blocked and moved views, alerts and the API.

Uses stand-in patch features (colour) instead of DINOv2, so it runs without PyTorch."""

from __future__ import annotations

import asyncio
import io

import numpy as np
import pytest
from PIL import Image, ImageDraw

from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject
from app.services.inventory_service import classify, covered
from app.services.item_recognizer import ItemRecognizer
from app.services.stock_level import ShelfReference, grid_for
from tests.test_watch import send, watch_env  # noqa: F401

W, H = 320, 240
ZONE = {"x": 0.1, "y": 0.5, "width": 0.8, "height": 0.4}


class ColourPatches(ItemRecognizer):
    def load(self) -> None:
        self.status = "ready"

    def patches(self, images, grid):
        out = []
        for img in images:
            small = img.convert("RGB").resize(grid, Image.Resampling.BOX)
            a = np.asarray(small, np.float32).reshape(-1, 3) - 128
            out.append(a / np.maximum(np.linalg.norm(a, axis=1, keepdims=True), 1e-6))
        return np.stack(out)


def shelf(items: int, background: str = "white", product: str = "red") -> bytes:
    """Ten product slots in ZONE, the first `items` filled."""
    img = Image.new("RGB", (W, H), background)
    d = ImageDraw.Draw(img)
    slot = ZONE["width"] * W / 10
    for i in range(items):
        x = ZONE["x"] * W + i * slot
        d.rectangle([x, ZONE["y"] * H, x + slot - 1, (ZONE["y"] + ZONE["height"]) * H], fill=product)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


@pytest.fixture
def env(watch_env):  # noqa: F811
    client, vision = watch_env
    container = client.app.state.container
    stock = container.inventory
    stock.vision = vision
    stock.recognizer = ColourPatches(container.repos)
    stock.recognizer.load()
    return client, vision, stock


def see(env, image: bytes, checks: int = 3) -> dict:
    """The camera shows `image` while the shelf is checked a few times."""
    client, _, stock = env
    send(client, image)
    for _ in range(checks):
        asyncio.run(stock.check())
    return client.get("/api/inventory").json()["shelves"][0]


def add(client, **changes) -> dict:
    body = {"device_id": "phone-1", "product": " Oat  milk ", "zone": ZONE, "low_at": 30, **changes}
    r = client.post("/api/inventory", json=body)
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture
def ready(env):
    """A shelf with both photos taken."""
    client, *_ = env
    send(client, shelf(10))
    row = add(client)
    assert row["state"] == "setup" and row["product"] == "Oat milk"
    assert client.post(f"/api/inventory/{row['id']}/photos/full").status_code == 200
    send(client, shelf(0))
    r = client.post(f"/api/inventory/{row['id']}/photos/empty")
    assert r.status_code == 200 and r.json()["has_full"] and r.json()["has_empty"]
    return env, row["id"]


def events(client, **params) -> list[tuple[str, int]]:
    return [(e["status"], e["level"]) for e in client.get("/api/inventory/events", params=params).json()["events"]]


def test_level_is_the_share_of_stocked_patches():
    rng = np.random.default_rng(0)
    unit = lambda a: a / np.linalg.norm(a, axis=-1, keepdims=True)  # noqa: E731
    grid = grid_for(640, 256)
    n = grid[0] * grid[1]
    full, empty = unit(rng.normal(size=(n, 64))), unit(rng.normal(size=(n, 64)))
    ref = ShelfReference(full, empty, grid)
    now = np.where((np.arange(n) < n // 4)[:, None], rng.permutation(full), empty)  # shuffled products
    reading = ref.read(now)
    assert reading.level == pytest.approx(0.25, abs=0.01) and reading.recognized
    assert not ref.read(unit(rng.normal(size=(n, 64)))).recognized  # looking at something else
    assert not ShelfReference(full, full, grid).usable


def test_grid_follows_the_shape_of_the_shelf():
    assert grid_for(640, 256)[0] > grid_for(640, 256)[1]
    assert grid_for(100, 2000) == (8, 48) and grid_for(5000, 50)[0] == 48


def test_status_does_not_flicker_around_the_limit():
    assert classify(30, 30, None) == "low" and classify(31, 30, "ok") == "ok"
    assert classify(35, 30, "low") == "low"  # must clearly rise first
    assert classify(39, 30, "low") == "ok"
    assert classify(5, 30, "ok") == "empty" and classify(12, 30, "empty") == "empty"


def test_covered_is_relative_to_the_shelf():
    zone = BoundingBox(x=0.5, y=0.5, width=0.2, height=0.2)
    assert covered(zone, BoundingBox(x=0.6, y=0, width=0.4, height=1)) == pytest.approx(0.5)
    assert covered(zone, BoundingBox(x=0, y=0, width=0.4, height=1)) == 0


def test_shelf_runs_low_then_empty_then_is_restocked(ready):
    env, _ = ready
    client = env[0]
    full = see(env, shelf(10))
    assert (full["state"], full["status"], full["level"]) == ("live", "ok", 100)
    assert events(client) == []  # full right after setup is no news
    assert see(env, shelf(6))["level"] == pytest.approx(60, abs=4)
    low = see(env, shelf(2))
    assert low["status"] == "low" and low["level"] == pytest.approx(20, abs=4)
    assert see(env, shelf(0))["status"] == "empty"
    assert see(env, shelf(10))["status"] == "ok"
    assert [s for s, _ in events(client)] == ["ok", "empty", "low"]


def test_short_change_raises_no_alert(ready):
    env, _ = ready
    see(env, shelf(10))
    see(env, shelf(0), checks=1)  # a cart passes for one check
    assert see(env, shelf(10))["status"] == "ok"
    assert events(env[0]) == []


def test_person_in_front_pauses_the_check(ready):
    env, shelf_id = ready
    client, vision, _ = env
    see(env, shelf(10))
    person = DetectedObject(name="person", confidence=0.9, bounding_box=BoundingBox(x=0.3, y=0.1, width=0.3, height=0.9))
    vision.detections = [person]
    blocked = see(env, shelf(0))
    assert (blocked["state"], blocked["status"]) == ("blocked", "ok")
    r = client.post(f"/api/inventory/{shelf_id}/photos/full")
    assert r.status_code == 409 and "in front" in r.json()["detail"]
    vision.detections = []
    assert see(env, shelf(0))["status"] == "empty"


def test_moved_camera_is_reported_instead_of_an_empty_shelf(ready):
    env, _ = ready
    see(env, shelf(10))
    moved = see(env, shelf(0, background="blue"))
    assert (moved["state"], moved["status"]) == ("view_changed", "ok")
    assert events(env[0]) == []


def test_still_shelf_is_not_measured_again(ready):
    env, _ = ready
    see(env, shelf(10))
    calls = env[1].calls
    for _ in range(5):
        asyncio.run(env[2].check())
    assert env[1].calls == calls


def test_status_survives_a_restart_without_repeating_the_alert(ready):
    env, _ = ready
    stock = env[2]
    see(env, shelf(1))
    stock._shelves.clear()
    stock._live.clear()
    assert see(env, shelf(1))["status"] == "low"
    assert len(events(env[0])) == 1


def test_alert_cursor_returns_only_newer_events(ready):
    env, _ = ready
    client = env[0]
    cursor = client.get("/api/inventory/events").json()["cursor"]
    assert cursor  # even with no events yet, so the first alert isn't skipped
    see(env, shelf(1))
    feed = client.get("/api/inventory/events", params={"since": cursor}).json()
    assert len(feed["events"]) == 1
    assert events(client, since=feed["cursor"]) == []


def test_identical_photos_are_rejected(env):
    client, *_ = env
    send(client, shelf(10))
    shelf_id = add(client)["id"]
    assert client.post(f"/api/inventory/{shelf_id}/photos/full").status_code == 200
    r = client.post(f"/api/inventory/{shelf_id}/photos/empty")
    assert r.status_code == 409 and "look the same" in r.json()["detail"]


def test_edit_photo_and_delete(ready):
    (client, _, stock), shelf_id = ready
    r = client.put(f"/api/inventory/{shelf_id}", json={"product": "Milk", "low_at": 50})
    assert (r.json()["product"], r.json()["low_at"]) == ("Milk", 50)
    photo = client.get(f"/api/inventory/{shelf_id}/photos/full")
    assert photo.headers["content-type"] == "image/jpeg"
    with Image.open(io.BytesIO(photo.content)) as img:
        assert img.size == (round(ZONE["width"] * W), round(ZONE["height"] * H))  # only the shelf is kept
    paths = [stock._get(str(client.app.state.settings.dev_user_id), shelf_id)[k] for k in ("full_path", "empty_path")]
    assert client.delete(f"/api/inventory/{shelf_id}").status_code == 204
    assert client.get("/api/inventory").json()["shelves"] == []
    for path in paths:
        with pytest.raises(Exception):
            stock.storage.download(path)


def test_bad_input_and_offline_camera(env):
    client, *_ = env
    zone = {**ZONE, "width": 0.01}
    for bad in ({"zone": zone}, {"product": "   "}, {"low_at": 0}):
        assert client.post("/api/inventory", json={"device_id": "x", "product": "a", "zone": ZONE, **bad}).status_code == 422
    row = add(client, device_id="never-seen")
    assert client.post(f"/api/inventory/{row['id']}/photos/full").status_code == 409
    assert client.put(f"/api/inventory/{'0' * 8}-0000-4000-8000-{'0' * 12}", json={"product": "a"}).status_code == 404


def test_off_without_the_recognizer(client):
    assert client.get("/api/inventory").json() == {"recognition": "disabled", "shelves": []}
    row = add(client)
    r = client.post(f"/api/inventory/{row['id']}/photos/full")
    assert r.status_code == 503 and "VISION_MODE" in r.json()["detail"]
