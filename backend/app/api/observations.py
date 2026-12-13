"""What the user says about one sighting: it's right, or it's wrong.

Giving it another name is /api/items/from-observation, which also learns from it."""

from __future__ import annotations

import asyncio
from uuid import UUID

from fastapi import APIRouter, Response, status

from app.api.deps import Memory, UserId

router = APIRouter(prefix="/observations", tags=["memories"])


@router.post("/{observation_id}/confirm", status_code=status.HTTP_204_NO_CONTENT)
async def confirm(observation_id: UUID, user_id: UserId, memory: Memory) -> Response:
    await asyncio.to_thread(memory.confirm_observation, user_id, str(observation_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{observation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove(observation_id: UUID, user_id: UserId, memory: Memory) -> Response:
    await asyncio.to_thread(memory.remove_observation, user_id, str(observation_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)
