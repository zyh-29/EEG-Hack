from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, Field

from app.schemas.observations import ObservationOut


class ObjectOut(BaseModel):
    id: UUID
    name: str
    category: str | None = None
    color: str | None = None
    description: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime
    observation_count: int = 0
    latest_observation: ObservationOut | None = None


class ObjectList(BaseModel):
    items: list[ObjectOut]
    total: int


class ObjectHistory(BaseModel):
    object: ObjectOut
    observations: list[ObservationOut]
