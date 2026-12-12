"""Time phrases in search questions ("yesterday", "2 hours ago") -> UTC ranges."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from app.services.time_range import parse_time_range, resolve_timezone

NY = resolve_timezone("America/New_York")
# Saturday 12 Dec 2026, 10:30 in New York (15:30 UTC).
NOW = datetime(2026, 12, 12, 15, 30, tzinfo=UTC)


def ny(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, day, hour, minute, tzinfo=NY).astimezone(UTC)


@pytest.mark.parametrize(
    ("query", "subject", "label", "start", "end"),
    [
        ("where were my keys yesterday", "where were my keys", "yesterday", ny(11, 0), ny(12, 0)),
        ("airpods today", "airpods", "today", ny(12, 0), NOW + timedelta(seconds=1)),
        ("my phone this morning?", "my phone ?", "this morning", ny(12, 5), NOW + timedelta(seconds=1)),
        ("mouse yesterday afternoon", "mouse", "yesterday afternoon", ny(11, 12), ny(11, 17)),
        ("keys last night", "keys", "last night", ny(11, 17), ny(12, 5)),
        ("wallet in the last 3 hours", "wallet", "in the last 3 hours", NOW - timedelta(hours=3), NOW + timedelta(seconds=1)),
        ("laptop in the past hour", "laptop", "in the last hour", NOW - timedelta(hours=1), NOW + timedelta(seconds=1)),
        ("where was my wallet last week", "where was my wallet", "last week", datetime(2026, 11, 30, tzinfo=NY).astimezone(UTC), ny(7, 0)),
        ("wallet this week", "wallet", "this week", ny(7, 0), NOW + timedelta(seconds=1)),
        ("glasses on monday", "glasses", "on Monday", ny(7, 0), ny(8, 0)),
        ("keys last saturday", "keys", "on Saturday", ny(5, 0), ny(6, 0)),
    ],
)
def test_windows_follow_the_askers_clock(
    query: str, subject: str, label: str, start: datetime, end: datetime
) -> None:
    rest, time_range = parse_time_range(query, NOW, NY)
    assert time_range is not None
    assert (rest, time_range.kind, time_range.label) == (subject, "window", label)
    assert (time_range.start, time_range.end) == (start, end)


@pytest.mark.parametrize(
    ("query", "label", "back"),
    [
        ("where were my keys 2 hours ago", "2 hours ago", timedelta(hours=2)),
        ("where was it an hour ago", "1 hour ago", timedelta(hours=1)),
        ("keys a couple of hours ago", "2 hours ago", timedelta(hours=2)),
        ("wallet 30 minutes ago", "30 minutes ago", timedelta(minutes=30)),
        ("laptop three days ago", "3 days ago", timedelta(days=3)),
    ],
)
def test_ago_means_as_of_that_moment(query: str, label: str, back: timedelta) -> None:
    _, time_range = parse_time_range(query, NOW, NY)
    assert time_range is not None and time_range.kind == "as_of" and time_range.start is None
    assert time_range.label == label and time_range.end == NOW - back
    assert time_range.contains(NOW - back) and not time_range.contains(NOW - back + timedelta(seconds=1))
    assert time_range.lead() == f"As of {label}"


@pytest.mark.parametrize(
    "query", ["where are my keys", "when did I last see my wallet", "last seen keys", "keys history"]
)
def test_questions_without_a_time_are_unchanged(query: str) -> None:
    assert parse_time_range(query, NOW, NY) == (query, None)


def test_day_boundaries_use_the_given_time_zone() -> None:
    # 01:30 Saturday in New York is already 06:30 Saturday in UTC: "yesterday" differs.
    late = datetime(2026, 12, 12, 6, 30, tzinfo=UTC)
    _, in_ny = parse_time_range("keys yesterday", late, NY)
    _, in_utc = parse_time_range("keys yesterday", late, UTC)
    assert in_ny and in_ny.start == ny(11, 0)
    assert in_utc and in_utc.start == datetime(2026, 12, 11, tzinfo=UTC)


def test_tonight_after_midnight_is_the_evening_that_just_ended() -> None:
    late = ny(12, 1, 30)
    _, time_range = parse_time_range("keys tonight", late, NY)
    assert time_range and time_range.start == ny(11, 17) and time_range.contains(ny(11, 23))


def test_unknown_time_zone_falls_back_to_utc() -> None:
    assert resolve_timezone("Not/AZone") is UTC
    assert resolve_timezone(None) is UTC
