"""End-to-end tests of the REST API in local mode (SQLite + disk)."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from fastapi.testclient import TestClient

from app.factory import create_app
from tests.conftest import make_settings

Img = Callable[..., bytes]


def capture(client: TestClient, image: bytes, **form: str) -> dict:
    res = client.post("/api/camera/capture", files={"image": ("f.jpg", image, "image/jpeg")}, data=form)
    assert res.status_code == 201, res.text
    return res.json()


def test_health_reports_real_status(client: TestClient) -> None:
    body = client.get("/api/health").json()
    assert body["status"] == "healthy"
    assert body["database"] == "connected"
    assert body["storage"] == "connected"
    assert body["vision_mode"] == "mock"
    assert body["enrichment"] == "off"


def test_capture_with_manual_label_persists_image_and_records(client: TestClient, make_image: Img, tmp_path: Path) -> None:
    body = capture(client, make_image(), object_label="Wallet", location_name="Desk")
    frame = body["frame"]
    assert body["observations_created"] == 1
    assert "not analyzed" in body["analysis_note"]
    obs = frame["observations"][0]
    assert obs["object_name"] == "Wallet" and obs["source"] == "manual"
    assert obs["location_description"] == "Desk" and obs["bounding_box"] is None

    stored = list((tmp_path / "frames").rglob("*.jpg"))
    assert len(stored) == 1
    img = client.get(frame["image_url"])
    assert img.status_code == 200 and img.headers["content-type"] == "image/jpeg"


def test_capture_without_label_in_mock_mode_creates_no_observations(client: TestClient, make_image: Img) -> None:
    body = capture(client, make_image())
    assert body["observations_created"] == 0
    assert body["frame"]["observations"] == []


def test_demo_detections_are_labeled_as_demo(client: TestClient, make_image: Img) -> None:
    body = capture(client, make_image(), include_demo_detections="true")
    sources = {o["source"] for o in body["frame"]["observations"]}
    assert sources == {"mock_demo"}
    answer = client.post("/api/search", json={"query": "where is my wallet"}).json()
    assert answer["found"] and "demo data" in answer["answer"]


def test_rejects_invalid_and_oversized_images(tmp_path: Path, make_image: Img) -> None:
    with TestClient(create_app(make_settings(tmp_path, max_upload_mb=1))) as c:
        bad = c.post("/api/camera/capture", files={"image": ("x.jpg", b"not an image", "image/jpeg")})
        assert bad.status_code == 422
        gif = c.post("/api/camera/capture", files={"image": ("x.gif", make_image("GIF"), "image/gif")})
        assert gif.status_code == 422 and "Unsupported" in gif.json()["detail"]
        big = c.post("/api/camera/capture", files={"image": ("x.jpg", b"0" * (1024 * 1024 + 10), "image/jpeg")})
        assert big.status_code == 413
        png = c.post("/api/camera/capture", files={"image": ("x.png", make_image("PNG"), "image/png")})
        assert png.status_code == 201


def test_history_search_and_object_listing(client: TestClient, make_image: Img) -> None:
    capture(client, make_image(), object_label="wallet", location_name="Desk", captured_at="2026-12-01T10:00:00Z")
    capture(client, make_image(), object_label="Wallet", location_name="Kitchen", captured_at="2026-12-02T10:00:00Z")

    objects = client.get("/api/objects").json()
    assert objects["total"] == 1
    wallet = objects["items"][0]
    assert wallet["observation_count"] == 2
    assert wallet["latest_observation"]["location_description"] == "Kitchen"

    history = client.get(f"/api/objects/{wallet['id']}/history").json()
    assert [o["location_description"] for o in history["observations"]] == ["Desk", "Kitchen"]

    result = client.post("/api/search", json={"query": "Where did I leave my wallet?"}).json()
    assert result["found"] is True
    assert result["location"] == "Kitchen"
    assert result["image_url"]
    assert [o["location_description"] for o in result["related_observations"]] == ["Desk"]


def test_search_is_honest_when_nothing_matches(client: TestClient) -> None:
    result = client.post("/api/search", json={"query": "Where are my AirPods?"}).json()
    assert result["found"] is False
    assert result["location"] is None and result["image_url"] is None
    assert "haven't observed" in result["answer"]
    assert client.post("/api/search", json={"query": "   "}).status_code == 422


def test_delete_memory_removes_records_file_and_orphans(client: TestClient, make_image: Img, tmp_path: Path) -> None:
    frame = capture(client, make_image(), object_label="keys")["frame"]
    assert client.delete(f"/api/memories/{frame['id']}").status_code == 204
    assert client.get(f"/api/memories/{frame['id']}").status_code == 404
    assert client.delete(f"/api/memories/{frame['id']}").status_code == 404
    assert list((tmp_path / "frames").rglob("*.jpg")) == []
    assert client.get("/api/objects").json()["total"] == 0


def test_pagination_and_stats(client: TestClient, make_image: Img) -> None:
    for i in range(3):
        capture(client, make_image(), object_label=f"item {i}")
    page = client.get("/api/memories?limit=2&offset=0").json()
    assert page["total"] == 3 and len(page["items"]) == 2
    assert len(client.get("/api/memories?limit=2&offset=2").json()["items"]) == 1
    assert client.get("/api/memories?limit=0").status_code == 422
    assert client.get("/api/stats").json() == {"objects": 3, "frames": 3}


def test_data_survives_restart(tmp_path: Path, make_image: Img) -> None:
    with TestClient(create_app(make_settings(tmp_path))) as c:
        capture(c, make_image(), object_label="passport", location_name="Drawer")
    with TestClient(create_app(make_settings(tmp_path))) as c:
        assert c.post("/api/search", json={"query": "where is my passport"}).json()["location"] == "Drawer"


def test_production_disables_dev_user(tmp_path: Path) -> None:
    with TestClient(create_app(make_settings(tmp_path, app_env="production"))) as c:
        assert c.get("/api/health").json()["dev_auth"] is False
        assert c.get("/api/objects").status_code == 401


def test_supabase_mode_without_credentials_fails_clearly(tmp_path: Path) -> None:
    with TestClient(create_app(make_settings(tmp_path, storage_mode="supabase"))) as c:
        health = c.get("/api/health").json()
        assert health["database"] == "not_configured" and health["status"] == "degraded"
        res = c.get("/api/objects")
        assert res.status_code == 503 and "SUPABASE" in res.json()["detail"]


def test_unknown_ids(client: TestClient) -> None:
    assert client.get("/api/objects/00000000-0000-4000-8000-00000000abcd").status_code == 404
    assert client.get("/api/memories/not-a-uuid").status_code == 422
