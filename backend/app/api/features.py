"""Plan-gated features. Theft check and guide-me are Business-only placeholders for
now: the endpoints enforce the plan so the frontend and demo flow are real."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime

from fastapi import APIRouter, Response
from pydantic import BaseModel

from app.api.deps import Billing, Memory, UserId

router = APIRouter(tags=["features"])


class PlaceholderFeature(BaseModel):
    feature: str
    status: str  # "coming_soon"
    message: str
    objects: list[dict] = []


@router.get("/features/room-3d", response_model=PlaceholderFeature)
async def room_3d(user_id: UserId, billing: Billing, memory: Memory) -> PlaceholderFeature:
    """Every plan. Returns the known objects and their latest 2D position, which
    the future 3D view will place in the room."""
    await asyncio.to_thread(billing.require, user_id, "room_3d")
    objects = await asyncio.to_thread(memory.list_objects, user_id)
    out = []
    for o in objects.items:
        latest = o.latest_observation
        out.append(
            {
                "name": o.name,
                "location": latest.location_description if latest else None,
                "box": latest.bounding_box.model_dump() if latest and latest.bounding_box else None,
                "last_seen": latest.observed_at.isoformat() if latest else None,
            }
        )
    return PlaceholderFeature(
        feature="room_3d",
        status="coming_soon",
        message="The rotatable 3D room is being built. Your plan includes it.",
        objects=out,
    )


@router.get("/features/theft-check", response_model=PlaceholderFeature)
async def theft_check(user_id: UserId, billing: Billing) -> PlaceholderFeature:
    """Business only: an item leaves the shelf and isn't paid for."""
    await asyncio.to_thread(billing.require, user_id, "theft_check")
    return PlaceholderFeature(
        feature="theft_check",
        status="coming_soon",
        message="Theft check for shops is being built. Your plan includes it.",
    )


@router.get("/features/guide-me", response_model=PlaceholderFeature)
async def guide_me(user_id: UserId, billing: Billing) -> PlaceholderFeature:
    """Business only: a path to the searched item, drawn in the live camera view and the
    3D room, updating as the cameras see the user walk."""
    await asyncio.to_thread(billing.require, user_id, "guide_me")
    return PlaceholderFeature(
        feature="guide_me",
        status="coming_soon",
        message="Guide-me is being built. Your plan includes it.",
    )


@router.get("/export")
async def export(user_id: UserId, billing: Billing, memory: Memory) -> Response:
    """Every plan: download every object and its sighting history as JSON."""
    await asyncio.to_thread(billing.require, user_id, "export")

    def build() -> dict:
        objects = memory.list_objects(user_id)
        return {
            "exported_at": datetime.now(UTC).isoformat(),
            "objects": [
                {
                    **o.model_dump(mode="json", exclude={"latest_observation"}),
                    "history": memory.get_object_history(user_id, str(o.id)).model_dump(mode="json")["observations"],
                }
                for o in objects.items
            ],
        }

    data = await asyncio.to_thread(build)
    return Response(
        content=json.dumps(data, indent=2),
        media_type="application/json",
        headers={"Content-Disposition": 'attachment; filename="recall-export.json"'},
    )
