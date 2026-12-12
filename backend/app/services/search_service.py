"""Natural-language search: interpret -> retrieve -> respond.

Phase 1 uses keyword matching over stored objects. Phase 2 can swap in
embedding similarity inside MemoryService.find_matching_objects without
changing this orchestration.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from typing import TYPE_CHECKING

from app.repositories.base import utc_now_iso
from app.schemas.observations import ObservationOut
from app.schemas.search import SearchResponse
from app.services.llm_service import LLMService
from app.services.memory_service import MemoryService

if TYPE_CHECKING:
    from app.services.watch_service import WatchService

logger = logging.getLogger(__name__)

MAX_RELATED = 10


class SearchService:
    def __init__(self, memory: MemoryService, llm: LLMService, watch: WatchService | None = None) -> None:
        self.memory = memory
        self.llm = llm
        self.watch = watch

    async def search(self, user_id: str, query: str) -> SearchResponse:
        interpretation = await self.llm.interpret_query(query)
        matches = await asyncio.to_thread(
            self.memory.find_matching_objects, user_id, interpretation.keywords
        )

        # Pick the best-scoring object that actually has observations;
        # ties go to the most recently seen one.
        best_name: str | None = None
        best_history: list[ObservationOut] = []
        best_key: tuple[float, str] | None = None
        best_semantic = False
        for match in top_matches(matches):
            history = await asyncio.to_thread(
                self.memory.get_object_history, user_id, match.object["id"]
            )
            if not history.observations:
                continue
            key = (match.score, history.observations[-1].observed_at.isoformat())
            if best_key is None or key > best_key:
                best_key, best_name, best_history = key, history.object.name, history.observations
                best_semantic = match.semantic

        latest = best_history[-1] if best_history else None
        answer = await self.llm.generate_response(
            query, interpretation, best_name, latest, best_history
        )
        if latest and best_semantic:
            answer = (
                f"Nothing is named exactly that; the closest item I track is \u201c{best_name}\u201d. "
                + answer
            )
        related = list(reversed(best_history[:-1]))[:MAX_RELATED]

        camera = await asyncio.to_thread(self._camera_for, user_id, latest, best_name) if latest else None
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
            last_seen=latest.observed_at if latest else None,
            location=latest.location_description if latest else None,
            confidence=latest.confidence if latest else None,
            frame_id=latest.frame_id if latest else None,
            image_url=latest.image_url if latest else None,
            bounding_box=latest.bounding_box if latest else None,
            source=latest.source if latest else None,
            keywords=interpretation.keywords,
            matched_by=("meaning" if best_semantic else "name") if latest else None,
            llm_mode=self.llm.name,
            related_observations=related,
            camera=camera,
        )
        evidence = ([str(latest.id)] if latest else []) + [str(o.id) for o in related]
        await asyncio.to_thread(self._record, user_id, response, evidence)
        return response

    def _camera_for(self, user_id: str, latest: ObservationOut, name: str | None):
        """Which camera saw the latest sighting (Watch frames only), and its live view of it."""
        if self.watch is None or name is None:
            return None
        frame = self.memory.repos.frames.get(user_id, str(latest.frame_id))
        device_id = ((frame or {}).get("metadata") or {}).get("device_id")
        if not device_id:
            return None  # manual capture: no camera to ask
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


def top_matches(matches: list, count: int = 5) -> list:
    """The best `count` matches plus any that tie with the last of them, so a tie
    is settled by who was seen last, not by the order objects were saved in."""
    if len(matches) <= count:
        return matches
    cutoff = matches[count - 1].score
    return [m for m in matches if m.score >= cutoff]
