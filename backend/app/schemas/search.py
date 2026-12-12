from __future__ import annotations

from datetime import datetime
from uuid import UUID

from typing import Literal

from pydantic import BaseModel, Field, field_validator

from app.schemas.observations import BoundingBox, ObservationOut, ObservationSource


class SearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=500)

    @field_validator("query")
    @classmethod
    def _strip(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("query must not be blank")
        return value


class SightingCamera(BaseModel):
    """The camera whose frame holds the latest sighting, and what it sees now."""

    device_id: str
    name: str | None = None
    location_name: str | None = None
    online: bool = False
    still_in_view: bool | None = Field(
        default=None,
        description="True: tracked in view right now. False: the camera has looked since "
        "and no longer sees it. None: unknown (offline, or nothing analyzed since).",
    )


class SearchResponse(BaseModel):
    query: str
    found: bool
    answer: str
    object_id: UUID | None = None
    object_name: str | None = None
    last_seen: datetime | None = None
    location: str | None = None
    confidence: float | None = None
    frame_id: UUID | None = None
    image_url: str | None = None
    bounding_box: BoundingBox | None = None
    source: ObservationSource | None = None
    keywords: list[str] = Field(default_factory=list)
    matched_by: Literal["name", "meaning"] | None = Field(
        default=None, description="'meaning' when matched by CLIP similarity, not the words"
    )
    llm_mode: str
    related_observations: list[ObservationOut] = Field(default_factory=list)
    camera: SightingCamera | None = None
