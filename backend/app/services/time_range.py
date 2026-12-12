"""Time phrases in search questions: "yesterday", "this morning", "2 hours ago".

``parse_time_range`` finds one time phrase in a question, removes it, and turns it
into a range of UTC instants. Day boundaries ("today", "this morning") follow the
asker's own time zone, which the browser sends with the search; without one, UTC.

Two kinds of range:

* window - sightings inside [start, end): "yesterday", "in the last 3 hours"
* as_of  - the state at one moment, i.e. the latest sighting at or before ``end``:
           "2 hours ago"

Pure standard library, so it can be tested without the web stack.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta, tzinfo
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

Kind = Literal["window", "as_of"]

_NUMBER_WORDS = {
    "a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
    "seven": 7, "eight": 8, "nine": 9, "ten": 10, "twelve": 12, "few": 3, "couple": 2,
}  # fmt: skip
_UNITS = {
    "minute": timedelta(minutes=1), "min": timedelta(minutes=1),
    "hour": timedelta(hours=1), "hr": timedelta(hours=1),
    "day": timedelta(days=1), "week": timedelta(weeks=1),
}  # fmt: skip
# Parts of a day, as local [start hour, end hour). Evening runs to midnight.
_PARTS = {"morning": (5, 12), "afternoon": (12, 17), "evening": (17, 24), "night": (17, 24)}
_WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")

_NUM = r"(\d{1,3}|" + "|".join(_NUMBER_WORDS) + r")"
_UNIT = r"(minute|min|hour|hr|day|week)s?"

# Order matters: the first pattern that matches wins.
_AGO = re.compile(rf"\b(?:a\s+)?{_NUM}\s+(?:of\s+)?{_UNIT}\s+ago\b")
# "in the last 3 hours", "past 2 days", "in the last hour", "the past week". A bare
# "last week" is the calendar week instead (see _LAST_WEEK).
_LAST_N = re.compile(
    rf"\b(?:(?:in|over|within|during)\s+)?(?:the\s+)?(?:last|past)\s+{_NUM}\s+{_UNIT}\b"
    rf"|\b(?:(?:in|over|within|during)\s+)?(?:the\s+(?:last|past)|past)\s+(){_UNIT}\b"
)
_YESTERDAY_PART = re.compile(r"\byesterday\s+(morning|afternoon|evening|night)\b")
_THIS_PART = re.compile(r"\b(?:this\s+(morning|afternoon|evening)|(tonight))\b")
_LAST_NIGHT = re.compile(r"\blast\s+night\b")
_YESTERDAY = re.compile(r"\byesterday\b")
_TODAY = re.compile(r"\b(?:today|so\s+far\s+today)\b")
_THIS_WEEK = re.compile(r"\bthis\s+week\b")
_LAST_WEEK = re.compile(r"\blast\s+week\b")
_WEEKDAY = re.compile(r"\b(?:(?:on|last)\s+)?(" + "|".join(_WEEKDAYS) + r")\b")


@dataclass(frozen=True)
class TimeRange:
    kind: Kind
    end: datetime  # UTC, exclusive for windows, inclusive for as_of
    label: str  # how the question said it, e.g. "yesterday", "2 hours ago"
    start: datetime | None = None  # UTC, inclusive; None for as_of

    def contains(self, moment: datetime) -> bool:
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=UTC)
        if self.kind == "as_of":
            return moment <= self.end
        assert self.start is not None
        return self.start <= moment < self.end

    def lead(self) -> str:
        """Sentence opener: "Yesterday", "In the last 3 hours", "As of 2 hours ago"."""
        text = f"as of {self.label}" if self.kind == "as_of" else self.label
        return text[0].upper() + text[1:]


def resolve_timezone(name: str | None) -> tzinfo:
    """IANA name from the browser ("America/New_York") -> tzinfo; unknown -> UTC."""
    if not name:
        return UTC
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        return UTC


def parse_time_range(query: str, now: datetime, tz: tzinfo = UTC) -> tuple[str, TimeRange | None]:
    """Return (question without the time phrase, range) - or (question, None)."""
    if now.tzinfo is None:
        now = now.replace(tzinfo=UTC)
    lowered = query.lower()
    local_now = now.astimezone(tz)
    today = local_now.date()

    def day_start(offset_days: int, hour: int = 0) -> datetime:
        day = today + timedelta(days=offset_days)
        return (datetime.combine(day, time(0), tzinfo=tz) + timedelta(hours=hour)).astimezone(UTC)

    def window(start: datetime, end: datetime, label: str) -> TimeRange:
        return TimeRange(kind="window", start=start, end=min(end, now + timedelta(seconds=1)), label=label)

    found: tuple[re.Match[str], TimeRange] | None = None

    if m := _AGO.search(lowered):
        n, unit = _amount(m.group(1)), m.group(2)
        found = m, TimeRange(kind="as_of", end=now - n * _UNITS[unit], label=_amount_label(n, unit) + " ago")
    elif m := _LAST_N.search(lowered):
        number, unit = (m.group(1), m.group(2)) if m.group(2) else (None, m.group(4))
        n = _amount(number) if number else 1
        label = f"in the last {_amount_label(n, unit)}" if number else f"in the last {_full(unit)}"
        found = m, window(now - n * _UNITS[unit], now + timedelta(seconds=1), label)
    elif m := _YESTERDAY_PART.search(lowered):
        a, b = _PARTS[m.group(1)]
        found = m, window(day_start(-1, a), day_start(-1, b), f"yesterday {m.group(1)}")
    elif m := _THIS_PART.search(lowered):
        part = m.group(1) or "evening"
        a, b = _PARTS[part]
        # Before 5 a.m., "tonight" is the evening that began yesterday.
        offset = -1 if m.group(2) and local_now.hour < 5 else 0
        found = m, window(
            day_start(offset, a), day_start(offset, b if offset == 0 else 29),
            "tonight" if m.group(2) else f"this {part}",
        )
    elif m := _LAST_NIGHT.search(lowered):
        found = m, window(day_start(-1, 17), day_start(0, 5), "last night")
    elif m := _YESTERDAY.search(lowered):
        found = m, window(day_start(-1), day_start(0), "yesterday")
    elif m := _TODAY.search(lowered):
        found = m, window(day_start(0), day_start(1), "today")
    elif m := _THIS_WEEK.search(lowered):
        found = m, window(day_start(-today.weekday()), day_start(1), "this week")
    elif m := _LAST_WEEK.search(lowered):
        monday = -today.weekday()
        found = m, window(day_start(monday - 7), day_start(monday), "last week")
    elif m := _WEEKDAY.search(lowered):
        target = _WEEKDAYS.index(m.group(1))
        back = (today.weekday() - target) % 7 or 7  # the most recent one before today
        found = m, window(day_start(-back), day_start(-back + 1), f"on {m.group(1).capitalize()}")

    if found is None:
        return query, None
    match, time_range = found
    rest = (query[: match.start()] + " " + query[match.end() :]).strip()
    return re.sub(r"\s{2,}", " ", rest), time_range


def _amount(word: str) -> int:
    return int(word) if word.isdigit() else _NUMBER_WORDS[word]


def _full(unit: str) -> str:
    return {"min": "minute", "hr": "hour"}.get(unit, unit)


def _amount_label(n: int, unit: str) -> str:
    unit = _full(unit)
    return f"{n} {unit}{'' if n == 1 else 's'}"
