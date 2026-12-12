"""Structured output contract for vision providers (mock now, real models in Phase 2)."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from app.schemas.observations import BoundingBox, ObservationSource


class DetectedObject(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    category: str | None = None
    color: str | None = None
    description: str | None = None
    location: str | None = None
    nearby_objects: list[str] = Field(default_factory=list)
    confidence: float = Field(ge=0, le=1)
    bounding_box: BoundingBox | None = None
    source: ObservationSource = "vision"
    # Which pixels are the thing itself (bool array, image height x width). 3D view only.
    mask: Any = Field(default=None, exclude=True, repr=False)


class SpatialRelationship(BaseModel):
    subject: str
    relation: str  # e.g. "left_of", "above", "near"
    target: str


class VisionResult(BaseModel):
    provider: str
    analyzed: bool = Field(description="True only if a real model inspected the image.")
    is_demo: bool = False
    scene_description: str | None = None
    objects: list[DetectedObject] = Field(default_factory=list)
    relationships: list[SpatialRelationship] = Field(default_factory=list)
    people: list[BoundingBox] = Field(
        default_factory=list, description="Where people are; used to blur stored images"
    )
    note: str = ""
