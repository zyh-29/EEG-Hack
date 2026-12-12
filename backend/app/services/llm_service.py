"""LLM service interface + deterministic mock implementation.

The mock never invents facts: responses are templated strictly from the
observations passed in. A real provider (Phase 2) must keep that contract by
grounding generation in the supplied observations only.
"""

from __future__ import annotations

import re
from abc import ABC, abstractmethod
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.core.config import Settings
from app.schemas.observations import ObservationOut
from app.utils.spatial import split_place

Intent = Literal["locate", "history"]

STOPWORDS = {
    "a", "about", "all", "am", "an", "and", "any", "are", "at", "be", "been", "can",
    "could", "did", "do", "does", "find", "for", "from", "have", "has", "i", "in",
    "is", "it", "its", "last", "leave", "left", "lost", "me", "my", "of", "on",
    "please", "put", "saw", "see", "seen", "show", "tell", "the", "there", "this",
    "time", "to", "was", "we", "were", "what", "when", "where", "which", "you",
    "your", "placed", "kept", "keep", "most", "recent", "recently", "latest", "ever",
    "did", "know", "whats", "wheres", "ive", "im", "dont", "remember", "located",
    "location", "currently", "now", "today", "yesterday", "go", "went",
}  # fmt: skip

UNSURE_BELOW = 0.5  # detections under this are worded as a guess until the user confirms them

HISTORY_HINTS = ("when", "history", "how many times", "every time", "all the times", "previous")


class QueryInterpretation(BaseModel):
    intent: Intent = "locate"
    keywords: list[str] = Field(default_factory=list)


class LLMService(ABC):
    name: str = "base"

    @abstractmethod
    async def interpret_query(self, query: str) -> QueryInterpretation: ...

    @abstractmethod
    async def generate_response(
        self,
        query: str,
        interpretation: QueryInterpretation,
        object_name: str | None,
        latest: ObservationOut | None,
        history: list[ObservationOut],
    ) -> str: ...


class MockLLMService(LLMService):
    """Rule-based stand-in for an LLM. Deterministic and evidence-only."""

    name = "mock"

    async def interpret_query(self, query: str) -> QueryInterpretation:
        lowered = query.lower()
        tokens = re.findall(r"[a-z0-9]+", lowered.replace("'", ""))
        keywords = [t for t in tokens if t not in STOPWORDS and len(t) > 1]
        intent: Intent = "history" if any(h in lowered for h in HISTORY_HINTS) else "locate"
        return QueryInterpretation(intent=intent, keywords=list(dict.fromkeys(keywords)))

    async def generate_response(
        self,
        query: str,
        interpretation: QueryInterpretation,
        object_name: str | None,
        latest: ObservationOut | None,
        history: list[ObservationOut],
    ) -> str:
        if latest is None or object_name is None:
            subject = " ".join(interpretation.keywords) or "that"
            return (
                f"I haven't seen {_article(subject)} yet. Put it where a camera can see it, "
                "and I'll remember where it is."
            )

        if is_uncertain(latest):
            sentence = f"Possibly your {object_name}: last seen"
        else:
            sentence = f"Your {object_name} {'were' if _is_plural(object_name) else 'was'} last seen"
        sentence += f"{where_phrase(latest)} {_ago(latest.observed_at)}."

        if interpretation.intent == "history" and len(history) > 1:
            sentence += f" It has been observed {len(history)} times in total."
        elif len(history) > 1:
            earlier = len(history) - 1
            sentence += f" There {'is' if earlier == 1 else 'are'} {earlier} earlier sighting{'' if earlier == 1 else 's'}."

        if latest.source == "mock_demo":
            sentence += " Note: this is demo data from mock vision mode, not a real detection."
        return sentence


def is_uncertain(obs: ObservationOut) -> bool:
    return obs.source == "vision" and obs.confidence < UNSURE_BELOW


def where_phrase(obs: ObservationOut) -> str:
    """" at Desk, near the pen and mug,": somewhere to go and look. The position in
    the picture is only used when nothing better is known."""
    place, position = split_place(obs.location_description)
    near = " and ".join(f"the {n}" for n in obs.nearby_objects[:2])
    if place and near:
        return f" at {place}, near {near},"
    if place:
        return f" at {place}"
    if near:
        return f" near {near}"
    return f" in the {position.replace('frame', 'picture')}" if position else " (no place recorded)"


def _ago(value: datetime, now: datetime | None = None) -> str:
    """Timezone-free phrasing ("5 minutes ago"); the UI shows the exact local time."""
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    seconds = max(0, int(((now or datetime.now(UTC)) - value).total_seconds()))
    if seconds < 60:
        return "just now"
    for unit, size in (("minute", 60), ("hour", 3600), ("day", 86400)):
        n = seconds // size
        nxt = {"minute": 60, "hour": 24, "day": 7}[unit]
        if n < nxt:
            return f"{n} {unit}{'' if n == 1 else 's'} ago"
    return f"on {value.astimezone(UTC).strftime('%b %d, %Y').replace(' 0', ' ')}"


def _fmt_time(value: datetime) -> str:
    return value.astimezone(UTC).strftime("%b %d, %Y at %H:%M UTC")


def _article(subject: str) -> str:
    return subject if subject == "that" else f"anything matching “{subject}”"


def build_llm_service(settings: Settings) -> LLMService:
    if settings.llm_mode == "mock":
        return MockLLMService()
    raise ValueError(f"Unsupported LLM_MODE: {settings.llm_mode}")


# Singular nouns that end in "s" (so they don't read as plural).
_SINGULAR_S = {"glass", "bus", "lens", "compass", "canvas", "iris", "atlas", "pass", "dress", "mattress"}


def _is_plural(name: str) -> bool:
    """'keys', 'airpods', 'glasses', 'headphones' -> True; 'wallet', 'compass' -> False."""
    last = name.strip().lower().split()[-1] if name.strip() else ""
    return last.endswith("s") and not last.endswith(("ss", "us", "is")) and last not in _SINGULAR_S
