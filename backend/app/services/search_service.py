"""Natural-language search: interpret -> retrieve -> respond.

Phase 1 uses keyword matching over stored objects. Phase 2 can swap in
embedding similarity inside MemoryService.find_matching_objects without
changing this orchestration.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from app.repositories.base import utc_now_iso
from app.schemas.observations import ObservationOut
from app.schemas.search import SearchResponse, SearchTimeRange
from app.services.llm_service import LLMService, _ago, _is_plural, is_uncertain, where_phrase
from app.services.memory_service import MemoryService
from app.services.time_range import TimeRange, parse_time_range, resolve_timezone
from app.utils.spatial import split_place

if TYPE_CHECKING:
    from app.services.watch_service import WatchService

logger = logging.getLogger(__name__)

MAX_RELATED = 10


class SearchService:
    def __init__(self, memory: MemoryService, llm: LLMService, watch: WatchService | None = None) -> None:
        self.memory = memory
        self.llm = llm
        self.watch = watch

    async def search(
        self,
        user_id: str,
        query: str,
        timezone: str | None = None,
        now: datetime | None = None,
        semantic: bool = True,
    ) -> SearchResponse:
        """semantic=False: match object names only (Free plan)."""
        now = now or datetime.now(UTC)
        # "where were my keys yesterday": the time phrase limits which sightings count.
        subject, time_range = parse_time_range(query, now, resolve_timezone(timezone))
        interpretation = await self.llm.interpret_query(subject)
        matches = await asyncio.to_thread(
            self.memory.find_matching_objects, user_id, interpretation.keywords, semantic
        )

        # Pick the best-scoring object that actually has observations (in the asked
        # time, when there is one); ties go to the most recently seen one.
        best_name: str | None = None
        best_history: list[ObservationOut] = []
        best_all: list[ObservationOut] = []
        best_key: tuple[bool, float, str] | None = None
        best_semantic = False
        for match in top_matches(matches):
            history = await asyncio.to_thread(
                self.memory.get_object_history, user_id, match.object["id"]
            )
            if not history.observations:
                continue
            in_time = (
                [o for o in history.observations if time_range.contains(o.observed_at)]
                if time_range
                else history.observations
            )
            newest = (in_time or history.observations)[-1]
            key = (bool(in_time), match.score, newest.observed_at.isoformat())
            if best_key is None or key > best_key:
                best_key, best_name = key, history.object.name
                best_history, best_all = in_time, history.observations
                best_semantic = match.semantic

        latest = best_history[-1] if best_history else None
        if time_range and latest is None and best_all:
            answer = _not_in_time(best_name or "item", time_range, best_all[-1])
        else:
            answer = await self.llm.generate_response(
                query, interpretation, best_name, latest, best_history
            )
            if latest and time_range:
                answer = f"{time_range.lead()}, {answer[0].lower()}{answer[1:]}"
        if latest and best_semantic:
            answer = (
                f"Nothing is named exactly that; the closest item I track is \u201c{best_name}\u201d. "
                + answer
            )
        related = list(reversed(best_history[:-1]))[:MAX_RELATED]

        # What the camera sees now only matters when this is the newest sighting.
        is_newest = latest is not None and best_all and latest.id == best_all[-1].id
        source = await asyncio.to_thread(self._source_camera, user_id, latest) if latest else {}
        camera = (
            await asyncio.to_thread(self._camera_for, user_id, latest, best_name, source.get("device_id"))
            if is_newest
            else None
        )
        if camera and camera.still_in_view is True:
            answer += f" {camera.name or 'The camera'} still sees it there right now."
        elif camera and camera.still_in_view is False:
            answer += (
                f" {camera.name or 'The camera'} has looked since and no longer sees it there, "
                "so it may have been moved."
            )

        response = SearchResponse(
            query=query,
            found=latest is not None,
            answer=answer,
            object_id=latest.object_id if latest else None,
            object_name=best_name,
            observation_id=latest.id if latest else None,
            last_seen=latest.observed_at if latest else None,
            location=latest.location_description if latest else None,
            place=split_place(latest.location_description)[0] if latest else None,
            nearby=latest.nearby_objects if latest else [],
            camera_name=source.get("camera_name"),
            confidence=latest.confidence if latest else None,
            uncertain=latest is not None and is_uncertain(latest),
            frame_id=latest.frame_id if latest else None,
            image_url=latest.image_url if latest else None,
            bounding_box=latest.bounding_box if latest else None,
            source=latest.source if latest else None,
            keywords=interpretation.keywords,
            matched_by=("meaning" if best_semantic else "name") if latest else None,
            llm_mode=self.llm.name,
            related_observations=related,
            camera=camera,
            time_range=(
                SearchTimeRange(
                    label=time_range.label, kind=time_range.kind,
                    start=time_range.start, end=time_range.end,
                )
                if time_range
                else None
            ),
        )
        evidence = ([str(latest.id)] if latest else []) + [str(o.id) for o in related]
        await asyncio.to_thread(self._record, user_id, response, evidence)
        return response

    def _source_camera(self, user_id: str, latest: ObservationOut) -> dict:
        """Metadata of the picture the sighting is in (device_id, camera_name)."""
        frame = self.memory.repos.frames.get(user_id, str(latest.frame_id))
        return (frame or {}).get("metadata") or {}

    def _camera_for(self, user_id: str, latest: ObservationOut, name: str | None, device_id: str | None):
        """Which camera saw the latest sighting (Watch frames only), and its live view of it."""
        if self.watch is None or name is None or not device_id:
            return None  # no device: a manual capture, so no camera to ask
        return self.watch.sighting(user_id, device_id, name, latest.observed_at)

    def _record(self, user_id: str, response: SearchResponse, observation_ids: list[str]) -> None:
        try:
            self.memory.repos.searches.create(
                {
                    "id": str(uuid.uuid4()),
                    "user_id": user_id,
                    "query": response.query,
                    "response": response.answer,
                    "related_observation_ids": observation_ids,
                    "created_at": utc_now_iso(),
                }
            )
        except Exception:
            # Search history is a log; never fail the search because of it.
            logger.exception("Could not record search history")


def _not_in_time(name: str, time_range: TimeRange, newest: ObservationOut) -> str:
    """The item is known, but no sighting falls in the asked time."""
    be = "were" if _is_plural(name) else "was"
    if time_range.kind == "as_of":
        opener = f"I hadn't seen your {name} yet as of {time_range.label}."
    else:
        opener = f"I didn't see your {name} {time_range.label}."
    return f"{opener} {'They' if be == 'were' else 'It'} {be} last seen{where_phrase(newest)} {_ago(newest.observed_at)}."


def top_matches(matches: list, count: int = 5) -> list:
    """The best `count` matches plus any that tie with the last of them, so a tie
    is settled by who was seen last, not by the order objects were saved in."""
    if len(matches) <= count:
        return matches
    cutoff = matches[count - 1].score
    return [m for m in matches if m.score >= cutoff]
