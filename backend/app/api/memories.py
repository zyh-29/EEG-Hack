"""Captured frames ("memories") and their observations."""

from __future__ import annotations

import asyncio
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response, status

from app.api.deps import Memory, UserId
from app.schemas.observations import FrameOut, MemoryPage, MemorySource

router = APIRouter(prefix="/memories", tags=["memories"])


@router.get("", response_model=MemoryPage)
async def list_memories(
    user_id: UserId,
    memory: Memory,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
    device: Annotated[
        str | None,
        Query(pattern=r"^[A-Za-z0-9_-]{1,64}$", description="A camera's device_id, or 'manual'"),
    ] = None,
    object_id: Annotated[UUID | None, Query(description="Only pictures this object was seen in")] = None,
) -> MemoryPage:
    return await asyncio.to_thread(
        memory.get_recent_memories, user_id, limit, offset, device, str(object_id) if object_id else None
    )


@router.get("/sources", response_model=list[MemorySource])
async def memory_sources(user_id: UserId, memory: Memory) -> list[MemorySource]:
    """Cameras that saved memories (device_id null = manual captures), for filtering."""
    return await asyncio.to_thread(memory.memory_sources, user_id)


@router.get("/{frame_id}", response_model=FrameOut)
async def get_memory(frame_id: UUID, user_id: UserId, memory: Memory) -> FrameOut:
    return await asyncio.to_thread(memory.get_memory, user_id, str(frame_id))


@router.get(
    "/{frame_id}/image",
    response_class=Response,
    responses={200: {"content": {"image/jpeg": {}, "image/png": {}, "image/webp": {}}}},
)
async def get_memory_image(frame_id: UUID, user_id: UserId, memory: Memory) -> Response:
    data, content_type = await asyncio.to_thread(memory.get_frame_image, user_id, str(frame_id))
    return Response(
        content=data, media_type=content_type, headers={"Cache-Control": "private, max-age=3600"}
    )


@router.delete("/{frame_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_memory(frame_id: UUID, user_id: UserId, memory: Memory) -> Response:
    await asyncio.to_thread(memory.delete_memory, user_id, str(frame_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)
