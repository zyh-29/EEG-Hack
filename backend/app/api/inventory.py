"""Inventory: shelf areas, how full they are, and stock alerts."""

from __future__ import annotations

import asyncio
from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response, status

from app.api.deps import Stock, UserId
from app.schemas.inventory import Inventory, PhotoKind, ShelfCreate, ShelfOut, ShelfUpdate, StockEvents

router = APIRouter(prefix="/inventory", tags=["inventory"])


@router.get("", response_model=Inventory)
async def overview(user_id: UserId, stock: Stock) -> Inventory:
    return await asyncio.to_thread(stock.overview, user_id)


@router.post("", response_model=ShelfOut, status_code=status.HTTP_201_CREATED)
async def create_shelf(body: ShelfCreate, user_id: UserId, stock: Stock) -> ShelfOut:
    """Mark a shelf area on a camera's view. It is measured once both photos exist."""
    return await asyncio.to_thread(stock.create, user_id, body)


@router.get("/events", response_model=StockEvents)
async def events(
    user_id: UserId,
    stock: Stock,
    since: Annotated[datetime | None, Query(description="Only events after this time")] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
) -> StockEvents:
    """Shelves that ran low, ran empty or were restocked, newest first."""
    return await asyncio.to_thread(stock.events, user_id, since, limit)


@router.put("/{shelf_id}", response_model=ShelfOut)
async def edit_shelf(shelf_id: UUID, body: ShelfUpdate, user_id: UserId, stock: Stock) -> ShelfOut:
    return await asyncio.to_thread(stock.edit, user_id, str(shelf_id), body)


@router.delete("/{shelf_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_shelf(shelf_id: UUID, user_id: UserId, stock: Stock) -> Response:
    await asyncio.to_thread(stock.delete, user_id, str(shelf_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{shelf_id}/photos/{kind}", response_model=ShelfOut)
async def take_photo(shelf_id: UUID, kind: PhotoKind, user_id: UserId, stock: Stock) -> ShelfOut:
    """Use the camera's current view as the shelf's "full" or "empty" photo."""
    return await stock.take_photo(user_id, str(shelf_id), kind)


@router.get("/{shelf_id}/photos/{kind}")
async def shelf_photo(shelf_id: UUID, kind: PhotoKind, user_id: UserId, stock: Stock) -> Response:
    data = await asyncio.to_thread(stock.photo, user_id, str(shelf_id), kind)
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "private, no-cache"})
