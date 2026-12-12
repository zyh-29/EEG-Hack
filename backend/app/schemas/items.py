"""My items: reference photos used to recognize the user's own things."""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field


class ItemSampleOut(BaseModel):
    id: UUID
    image_url: str
    source: Literal["photo", "correction"]
    created_at: datetime


class ItemOut(BaseModel):
    name: str
    samples: list[ItemSampleOut]


class ItemList(BaseModel):
    status: str = Field(description="Recognizer status: ready | not_loaded | error | disabled")
    items: list[ItemOut]


class FromObservationRequest(BaseModel):
    observation_id: UUID
    name: str = Field(min_length=1, max_length=60)
