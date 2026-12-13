"""Answers name a place to go and look, weak sightings are worded as a guess, and
the user can confirm or remove one."""

from __future__ import annotations

import uuid

from app.utils.spatial import split_place
from tests.conftest import image_bytes
from tests.test_watch import det, send, watch_env  # noqa: F401


def _ask(client, query: str) -> dict:
    return client.post("/api/search", json={"query": query}).json()


def test_split_place() -> None:
    assert split_place("Desk · lower left of the frame") == ("Desk", "lower left of the frame")
    assert split_place("center of the frame") == (None, "center of the frame")
    assert split_place("Home · Desk") == ("Home · Desk", None)
    assert split_place(None) == (None, None)


def test_answer_names_the_place_and_what_is_nearby(watch_env) -> None:  # noqa: F811
    client, vision = watch_env
    vision.detections = [det("wallet", 0.4, 0.4), det("mug", 0.5, 0.5)]
    send(client, image_bytes())
    body = _ask(client, "where is my wallet")
    assert body["answer"].startswith("Your wallet was last seen at Desk, near the mug, just now.")
    assert body["place"] == "Desk" and body["nearby"] == ["mug"]
    assert body["uncertain"] is False
    assert "of the frame" not in body["answer"]


def test_weak_sighting_is_a_guess_until_confirmed(watch_env) -> None:  # noqa: F811
    client, vision = watch_env
    vision.detections = [det("wallet", 0.4, 0.4, conf=0.35)]
    send(client, image_bytes())
    body = _ask(client, "where is my wallet")
    assert body["uncertain"] is True
    assert body["answer"].startswith("Possibly your wallet: last seen at Desk")

    url = f"/api/observations/{body['observation_id']}"
    assert client.post(f"{url}/confirm").status_code == 204
    body = _ask(client, "where is my wallet")
    assert body["uncertain"] is False and body["answer"].startswith("Your wallet was last seen")


def test_removing_a_wrong_sighting_falls_back_to_the_one_before(watch_env) -> None:  # noqa: F811
    client, vision = watch_env
    vision.detections = [det("wallet", 0.1, 0.6)]
    send(client, image_bytes(box=(20, 140)))
    first = _ask(client, "wallet")["observation_id"]
    vision.detections = [det("wallet", 0.7, 0.2)]
    send(client, image_bytes(box=(230, 30)))
    send(client, image_bytes(box=(230, 30)))
    latest = _ask(client, "wallet")["observation_id"]
    assert latest != first
    frames = client.get("/api/memories").json()["total"]

    assert client.delete(f"/api/observations/{latest}").status_code == 204
    assert _ask(client, "wallet")["observation_id"] == first
    assert client.delete(f"/api/observations/{first}").status_code == 204
    assert _ask(client, "wallet")["found"] is False
    assert client.get("/api/objects").json()["total"] == 0
    assert client.get("/api/memories").json()["total"] == frames  # pictures are kept
    assert client.delete(f"/api/observations/{uuid.uuid4()}").status_code == 404


def test_memories_filtered_by_item(client) -> None:
    for label in ("keys", "wallet", "keys"):
        r = client.post(
            "/api/camera/capture",
            files={"image": ("f.jpg", image_bytes(), "image/jpeg")},
            data={"object_label": label},
        )
        assert r.status_code == 201
    ids = {o["name"]: o["id"] for o in client.get("/api/objects").json()["items"]}
    page = client.get("/api/memories", params={"object_id": ids["keys"], "limit": 1}).json()
    assert page["total"] == 2 and len(page["items"]) == 1
    page = client.get("/api/memories", params={"object_id": ids["wallet"], "device": "manual"}).json()
    assert [o["object_name"] for f in page["items"] for o in f["observations"]] == ["wallet"]
