"""Alias and meaning-based search matching."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.factory import create_app
from tests.conftest import image_bytes, make_settings


class FakeMatcher:
    status = "ready"

    def __init__(self, table: dict[str, str]) -> None:
        self.table = table
        self.calls = 0

    def match(self, terms, vocabulary):
        self.calls += 1
        return [(self.table[t], 0.93) for t in terms if t in self.table and self.table[t] in vocabulary]


def _client(tmp_path, matcher=None):
    app = create_app(make_settings(tmp_path, vision_classes="airpods=airpods case|wireless earbuds,glasses,keys"))
    memory = app.state.container.memory
    memory.matcher = matcher
    return TestClient(app)


def _capture(client, label):
    r = client.post(
        "/api/camera/capture",
        files={"image": ("f.jpg", image_bytes(), "image/jpeg")},
        data={"object_label": label, "location_name": "Desk"},
    )
    assert r.status_code == 201, r.text


def test_alias_words_find_item(tmp_path) -> None:
    with _client(tmp_path) as client:
        _capture(client, "airpods")
        body = client.post("/api/search", json={"query": "where are my earbuds?"}).json()
        assert body["found"] is True and body["object_name"] == "airpods"
        assert body["matched_by"] == "name"
        # generic alias words alone don't match
        assert client.post("/api/search", json={"query": "where is the case"}).json()["found"] is False


def test_meaning_fallback_only_when_no_word_match(tmp_path) -> None:
    matcher = FakeMatcher({"spectacles": "glasses", "keys": "glasses"})
    with _client(tmp_path, matcher) as client:
        _capture(client, "glasses")
        _capture(client, "keys")
        body = client.post("/api/search", json={"query": "where are my spectacles"}).json()
        assert body["found"] is True and body["object_name"] == "glasses"
        assert body["matched_by"] == "meaning"
        assert "closest item" in body["answer"]
        calls = matcher.calls
        body = client.post("/api/search", json={"query": "where are my keys"}).json()
        assert body["object_name"] == "keys" and body["matched_by"] == "name"
        assert matcher.calls == calls  # exact match never consults the matcher


def test_meaning_match_ignores_untracked_names(tmp_path) -> None:
    with _client(tmp_path, FakeMatcher({"spectacles": "glasses"})) as client:
        _capture(client, "keys")
        assert client.post("/api/search", json={"query": "spectacles"}).json()["found"] is False


def test_answer_times_are_relative_not_utc() -> None:
    from datetime import UTC, datetime, timedelta

    from app.services.llm_service import _ago

    now = datetime(2026, 12, 11, 12, 0, tzinfo=UTC)
    assert _ago(now - timedelta(seconds=10), now) == "just now"
    assert _ago(now - timedelta(minutes=1), now) == "1 minute ago"
    assert _ago(now - timedelta(hours=3), now) == "3 hours ago"
    assert _ago(now - timedelta(days=9), now) == "on Dec 2, 2026"


def test_most_recently_seen_match_wins_among_many(tmp_path) -> None:
    """Six equally good matches: the one seen last answers, even if it was saved first."""
    with _client(tmp_path) as client:
        colors = ["red", "blue", "green", "black", "white", "gray"]
        for day, color in zip([9, 1, 2, 3, 4, 5], colors, strict=True):
            r = client.post(
                "/api/camera/capture",
                files={"image": ("f.jpg", image_bytes(), "image/jpeg")},
                data={"object_label": f"{color} keyboard", "location_name": color, "captured_at": f"2026-12-0{day}T10:00:00Z"},
            )
            assert r.status_code == 201, r.text
        body = client.post("/api/search", json={"query": "where is my keyboard"}).json()
        assert body["object_name"] == "red keyboard" and body["location"] == "red"
