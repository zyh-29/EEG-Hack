from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator

# Where an observation came from. "manual" = user-provided label,
# "mock_demo" = canned demo data from the mock vision service (NOT real analysis),
# "vision" = a real vision model (Phase 2).
ObservationSource = Literal["manual", "mock_demo", "vision"]


class BoundingBox(BaseModel):
    """Normalized coordinates (0-1) relative to the frame's width/height."""

    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)

    @model_validator(mode="after")
    def _inside_frame(self) -> BoundingBox:
        if self.x + self.width > 1.0001 or self.y + self.height > 1.0001:
            raise ValueError("bounding box must lie within the frame")
        return self


class ObservationOut(BaseModel):
    id: UUID
    object_id: UUID
    object_name: str | None = None
    frame_id: UUID
    location_description: str | None = None
    nearby_objects: list[str] = Field(default_factory=list)
    bounding_box: BoundingBox | None = None
    confidence: float = Field(ge=0, le=1)
    source: ObservationSource
    observed_at: datetime
    created_at: datetime
    image_url: str | None = None


class FrameOut(BaseModel):
    id: UUID
    captured_at: datetime
    location_name: str | None = None
    width: int
    height: int
    processing_status: str
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime
    image_url: str | None = None
    observations: list[ObservationOut] = Field(default_factory=list)


class MemorySource(BaseModel):
    """A camera (or manual captures, device_id None) that saved memories."""

    device_id: str | None
    name: str | None = None
    frames: int
    last_captured_at: datetime | None = None


class MemoryPage(BaseModel):
    items: list[FrameOut]
    total: int
    limit: int
    offset: int


class CaptureResponse(BaseModel):
    frame: FrameOut
    scene_description: str | None = None
    vision_mode: str
    analysis_note: str
    observations_created: int
