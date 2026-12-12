"""Opt-in retention: old Watch frames go, manual captures and latest sightings stay."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.factory import prune_once
from tests.conftest import make_settings
from tests.test_watch import det, send, watch_env  # noqa: F401


def test_prune_keeps_latest_sighting_and_manual_captures(watch_env, make_image) -> None:  # noqa: F811
    client, vision = watch_env
    container = client.app.state.container
    memory = container.memory

    vision.detections = [det("wallet", 0.1, 0.6)]
    baseline = send(client, make_image(box=(20, 140)))["frame"]["id"]
    vision.detections = [det("wallet", 0.7, 0.2)]
    send(client, make_image(box=(230, 30)))
    moved = send(client, make_image(box=(230, 30)))
    assert moved["stored"]
    latest = moved["frame"]["id"]

    vision.detections = []  # the manual photo shows no wallet
    manual = client.post(
        "/api/camera/capture",
        files={"image": ("m.jpg", make_image(box=(60, 60)), "image/jpeg")},
        data={"object_label": "keys", "location_name": "Desk"},
    ).json()["frame"]["id"]

    user = next(iter(container.watch._devices))[0]
    future = datetime.now(UTC) + timedelta(days=1)  # everything counts as "old"
    assert memory.prune_watch_frames(user, future) == 1

    ids = {m["id"] for m in client.get("/api/memories").json()["items"]}
    assert baseline not in ids  # superseded Watch frame removed
    assert latest in ids  # still answers "where is my wallet"
    assert manual in ids  # manual captures are never pruned
    assert client.post("/api/search", json={"query": "where is my wallet"}).json()["found"]


def test_prune_respects_age(watch_env, make_image, tmp_path) -> None:  # noqa: F811
    client, vision = watch_env
    container = client.app.state.container
    vision.detections = [det("wallet", 0.1, 0.6)]
    send(client, make_image(box=(20, 140)))
    vision.detections = [det("wallet", 0.7, 0.2)]
    send(client, make_image(box=(230, 30)))
    assert send(client, make_image(box=(230, 30)))["stored"]
    settings = make_settings(tmp_path, watch_retention_days=30)
    assert prune_once(container, settings) == 0  # nothing is 30 days old yet
