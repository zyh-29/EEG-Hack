"""GET /api/stats — counts for the dashboard."""

from __future__ import annotations

import asyncio

from fastapi import APIRouter
from pydantic import BaseModel

from app.api.deps import Memory, UserId

router = APIRouter(tags=["stats"])


class StatsResponse(BaseModel):
    objects: int
    frames: int


@router.get("/stats", response_model=StatsResponse)
async def stats(user_id: UserId, memory: Memory) -> StatsResponse:
    return StatsResponse(**await asyncio.to_thread(memory.stats, user_id))
