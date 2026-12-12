"""Search questions with a time in them: "where were my keys yesterday"."""

from __future__ import annotations

from datetime import UTC, datetime, time, timedelta

from fastapi.testclient import TestClient

from tests.conftest import image_bytes


def _capture(client: TestClient, label: str, where: str, at: datetime) -> None:
    r = client.post(
        "/api/camera/capture",
        files={"image": ("f.jpg", image_bytes(), "image/jpeg")},
        data={"object_label": label, "location_name": where, "captured_at": at.isoformat()},
    )
    assert r.status_code == 201, r.text


def _ask(client: TestClient, query: str, timezone: str | None = "UTC") -> dict:
    body: dict[str, str] = {"query": query}
    if timezone:
        body["timezone"] = timezone
    r = client.post("/api/search", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _yesterday_at(hour: int) -> datetime:
    day = datetime.now(UTC).date() - timedelta(days=1)
    return datetime.combine(day, time(hour), tzinfo=UTC)


def test_yesterday_answers_with_yesterdays_place_not_the_latest(client: TestClient) -> None:
    _capture(client, "keys", "Kitchen counter", _yesterday_at(9))
    _capture(client, "keys", "Hallway shelf", _yesterday_at(18))
    _capture(client, "keys", "Desk", datetime.now(UTC) - timedelta(minutes=1))

    body = _ask(client, "where were my keys yesterday?")
    assert body["found"] is True and body["object_name"] == "keys"
    assert body["location"] == "Hallway shelf"
    assert body["answer"].startswith("Yesterday, your keys were last seen at Hallway shelf")
    assert "earlier sighting" in body["answer"]  # the 09:00 one; today's doesn't count
    assert [o["location_description"] for o in body["related_observations"]] == ["Kitchen counter"]
    assert body["time_range"]["label"] == "yesterday" and body["time_range"]["kind"] == "window"
    assert body["keywords"] == ["keys"]  # the time words are not search words

    # Without a time, the newest place wins as before.
    plain = _ask(client, "where are my keys")
    assert plain["location"] == "Desk" and plain["time_range"] is None


def test_ago_returns_where_it_was_at_that_moment(client: TestClient) -> None:
    now = datetime.now(UTC)
    _capture(client, "wallet", "Car", now - timedelta(hours=5))
    _capture(client, "wallet", "Bag", now - timedelta(minutes=30))

    body = _ask(client, "where was my wallet 2 hours ago")
    assert body["found"] is True and body["location"] == "Car"
    assert body["answer"].startswith("As of 2 hours ago, your wallet was last seen at Car")
    assert body["time_range"]["kind"] == "as_of" and body["time_range"]["start"] is None


def test_no_sighting_in_that_time_says_so_and_gives_the_last_one(client: TestClient) -> None:
    _capture(client, "glasses", "Nightstand", datetime.now(UTC) - timedelta(minutes=5))

    body = _ask(client, "where were my glasses yesterday")
    assert body["found"] is False and body["object_name"] == "glasses"
    assert body["answer"].startswith("I didn't see your glasses yesterday.")
    assert "They were last seen at Nightstand" in body["answer"]

    early = _ask(client, "where were my glasses 3 hours ago")
    assert early["found"] is False
    assert early["answer"].startswith("I hadn't seen your glasses yet as of 3 hours ago.")


def test_unknown_item_with_a_time_is_still_not_found(client: TestClient) -> None:
    body = _ask(client, "where was my umbrella yesterday")
    assert body["found"] is False and body["object_name"] is None
    assert "umbrella" in body["answer"] and "yesterday" not in body["keywords"]


def test_time_zone_is_optional_and_bad_ones_fall_back_to_utc(client: TestClient) -> None:
    _capture(client, "phone", "Sofa", datetime.now(UTC) - timedelta(minutes=2))
    assert _ask(client, "phone in the last hour", timezone=None)["found"] is True
    assert _ask(client, "phone in the last hour", timezone="Mars/Olympus")["found"] is True
