"""Inventory: shelf areas on camera views and how full they are."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.schemas.observations import BoundingBox

StockStatus = Literal["ok", "low", "empty"]
PhotoKind = Literal["full", "empty"]
# What the check is doing right now (separate from the last known stock status).
ShelfState = Literal["setup", "checking", "live", "blocked", "view_changed", "offline", "unavailable"]


def _clean(name: str) -> str:
    name = " ".join(name.split())
    if not name:
        raise ValueError("Enter a product name.")
    return name


class ShelfUpdate(BaseModel):
    product: str = Field(min_length=1, max_length=80)
    low_at: int = Field(default=30, ge=10, le=80, description="Low when this % full or less")

    _name = field_validator("product")(_clean)


class ShelfCreate(ShelfUpdate):
    device_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    zone: BoundingBox

    @model_validator(mode="after")
    def _zone_size(self) -> ShelfCreate:
        if self.zone.width < 0.03 or self.zone.height < 0.03:
            raise ValueError("The shelf area is too small. Draw a bigger box.")
        return self


class ShelfOut(BaseModel):
    id: str
    product: str
    device_id: str
    camera_name: str | None = None
    zone: BoundingBox
    low_at: int
    has_full: bool
    has_empty: bool
    state: ShelfState
    status: StockStatus | None = None  # last confirmed status; None until first measured
    level: int | None = None  # percent
    checked_at: datetime | None = None


class Inventory(BaseModel):
    recognition: Literal["not_loaded", "ready", "error", "disabled"]
    shelves: list[ShelfOut]


class StockEvent(BaseModel):
    id: str
    shelf_id: str
    product: str
    camera_name: str | None = None
    status: StockStatus  # "ok" = restocked
    level: int
    at: datetime


class StockEvents(BaseModel):
    events: list[StockEvent]  # newest first
    cursor: datetime | None = None  # pass back as `since` to get only newer events
