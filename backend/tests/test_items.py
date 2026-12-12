"""My items: enrollment, recognition in Watch mode, and label corrections.

Uses a stand-in embedding (average colour) instead of DINOv2 so the real
matching / storage / API code runs without PyTorch.
"""

from __future__ import annotations

import io

import numpy as np
import pytest
from PIL import Image, ImageDraw

from app.services.item_recognizer import ItemRecognizer
from tests.test_watch import det, send, watch_env  # noqa: F401

W, H = 320, 240


class ColourRecognizer(ItemRecognizer):
    def load(self) -> None:
        self.status = "ready"

    def embed(self, images):
        out = []
        for img in images:
            v = np.asarray(img.convert("RGB"), dtype=np.float32).reshape(-1, 3).mean(0) - 128
            out.append(v / (np.linalg.norm(v) or 1))
        return np.stack(out).astype(np.float32)


def scene(*squares: tuple[float, float, str]) -> bytes:
    """White frame with coloured squares at normalized (x, y), 15% wide like det()."""
    img = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(img)
    for x, y, colour in squares:
        d.rectangle([x * W, y * H, (x + 0.15) * W, (y + 0.15) * H], fill=colour)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


@pytest.fixture
def items_env(watch_env):  # noqa: F811
    client, vision = watch_env
    container = client.app.state.container
    rec = ColourRecognizer(container.repos)
    rec.load()
    container.recognizer = rec
    container.watch.recognizer = rec
    return client, vision


def enroll(client, name: str, image: bytes) -> dict:
    r = client.post("/api/items/photos", data={"name": name}, files={"image": ("p.png", image, "image/png")})
    assert r.status_code == 201, r.text
    return r.json()


def test_enrolled_item_renames_detector_guess(items_env) -> None:
    client, vision = items_env
    # Enrollment photo: the detector boxes the red thing (as a "computer mouse").
    vision.detections = [det("computer mouse", 0.4, 0.4, conf=0.3)]
    sample = enroll(client, "AirPods", scene((0.4, 0.4, "red")))
    assert client.get(sample["image_url"]).status_code == 200

    listing = client.get("/api/items").json()
    assert listing["status"] == "ready"
    assert [(i["name"], len(i["samples"])) for i in listing["items"]] == [("airpods", 1)]

    # Watch: red thing (called "computer mouse") and an unenrolled blue mug.
    vision.detections = [det("computer mouse", 0.1, 0.6, conf=0.4), det("mug", 0.6, 0.2)]
    first = send(client, scene((0.1, 0.6, "red"), (0.6, 0.2, "blue")))
    names = {o["name"] for o in first["scene"]}
    assert names == {"airpods", "mug"}  # recognized; the unknown mug keeps its label
    found = client.post("/api/search", json={"query": "where are my airpods"}).json()
    assert found["found"] and found["object_name"] == "airpods"


def test_weak_detection_is_rescued_when_recognized(items_env) -> None:
    client, vision = items_env
    vision.detections = [det("phone", 0.4, 0.4, conf=0.3)]
    enroll(client, "wallet", scene((0.4, 0.4, "green")))
    # Below the report threshold on its own (0.05), but it clearly is the wallet.
    vision.detections = [det("book", 0.2, 0.2, conf=0.05)]
    r = send(client, scene((0.2, 0.2, "green")))
    assert [o["name"] for o in r["scene"]] == ["wallet"]


def test_fix_label_relabels_and_learns(items_env) -> None:
    client, vision = items_env
    vision.detections = [det("phone", 0.3, 0.3)]
    stored = send(client, scene((0.3, 0.3, "blue")))
    obs = stored["frame"]["observations"][0]
    assert obs["object_name"] == "phone"

    r = client.post("/api/items/from-observation", json={"observation_id": obs["id"], "name": "keys"})
    assert r.status_code == 201 and r.json()["source"] == "correction"
    memory = client.get(f"/api/memories/{stored['frame']['id']}").json()
    assert [o["object_name"] for o in memory["observations"]] == ["keys"]
    names = {o["name"] for o in client.get("/api/objects").json()["items"]}
    assert "keys" in names and "phone" not in names  # the wrong label is gone

    # Next time the same thing is seen it is recognized as keys.
    client.delete("/api/watch/state?device_id=phone-1")
    vision.detections = [det("phone", 0.6, 0.6)]
    again = send(client, scene((0.6, 0.6, "blue")))
    assert [o["name"] for o in again["scene"]] == ["keys"]


def test_delete_sample_and_item(items_env) -> None:
    client, vision = items_env
    vision.detections = [det("phone", 0.4, 0.4)]
    a = enroll(client, "keys", scene((0.4, 0.4, "red")))
    enroll(client, "keys", scene((0.4, 0.4, "red")))
    assert client.delete(f"/api/items/samples/{a['id']}").status_code == 204
    assert len(client.get("/api/items").json()["items"][0]["samples"]) == 1
    assert client.delete("/api/items/keys").status_code == 204
    assert client.get("/api/items").json()["items"] == []
    assert client.delete("/api/items/keys").status_code == 404


def test_items_unavailable_in_mock_mode(watch_env) -> None:  # noqa: F811
    client, _ = watch_env
    assert client.get("/api/items").json()["status"] == "disabled"
    r = client.post("/api/items/photos", data={"name": "x"}, files={"image": ("p.png", scene(), "image/png")})
    assert r.status_code == 503
