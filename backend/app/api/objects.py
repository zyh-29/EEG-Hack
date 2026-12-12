"""Known objects and their sighting history."""

from __future__ import annotations

import asyncio
from uuid import UUID

from fastapi import APIRouter

from app.api.deps import Memory, UserId
from app.schemas.journey import ObjectJourney
from app.schemas.objects import ObjectHistory, ObjectList, ObjectOut
from app.services.journey_service import object_journey

router = APIRouter(prefix="/objects", tags=["objects"])


@router.get("", response_model=ObjectList)
async def list_objects(user_id: UserId, memory: Memory) -> ObjectList:
    return await asyncio.to_thread(memory.list_objects, user_id)


@router.get("/{object_id}", response_model=ObjectOut)
async def get_object(object_id: UUID, user_id: UserId, memory: Memory) -> ObjectOut:
    return await asyncio.to_thread(memory.get_object, user_id, str(object_id))


@router.get("/{object_id}/history", response_model=ObjectHistory)
async def get_object_history(object_id: UUID, user_id: UserId, memory: Memory) -> ObjectHistory:
    """Observations in chronological order (oldest first)."""
    return await asyncio.to_thread(memory.get_object_history, user_id, str(object_id))


@router.get("/{object_id}/journey", response_model=ObjectJourney)
async def get_object_journey(object_id: UUID, user_id: UserId, memory: Memory) -> ObjectJourney:
    """The places this item stayed, oldest first, with a photo of each."""
    return await asyncio.to_thread(object_journey, memory, user_id, str(object_id))
