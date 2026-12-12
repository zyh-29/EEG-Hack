from __future__ import annotations

from datetime import datetime
from uuid import UUID

from typing import Literal

from pydantic import BaseModel, Field, field_validator

from app.schemas.observations import BoundingBox, ObservationOut, ObservationSource


class SearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    timezone: str | None = Field(
        default=None,
        max_length=64,
        description="The asker's IANA time zone (e.g. America/New_York), so that "
        "'today' or 'this morning' follow their clock. Unknown or missing: UTC.",
    )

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


class SearchTimeRange(BaseModel):
    """The time phrase found in the question, e.g. "yesterday" or "2 hours ago"."""

    label: str
    kind: Literal["window", "as_of"] = Field(
        description="window: sightings between start and end. as_of: the latest sighting at or before end."
    )
    start: datetime | None = None
    end: datetime


class SearchResponse(BaseModel):
    query: str
    found: bool
    answer: str
    object_id: UUID | None = None
    object_name: str | None = None
    observation_id: UUID | None = Field(default=None, description="The sighting this answer is based on")
    last_seen: datetime | None = None
    location: str | None = None
    place: str | None = Field(default=None, description="The named place alone, without the position in the picture")
    nearby: list[str] = Field(default_factory=list, description="Items seen next to it")
    camera_name: str | None = Field(default=None, description="Camera that took the picture, even if it is off now")
    confidence: float | None = None
    uncertain: bool = Field(default=False, description="A weak detection nobody confirmed: may be something else")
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
    time_range: SearchTimeRange | None = Field(
        default=None, description="Set when the question limited the time; 'found' is within it."
    )
