from __future__ import annotations

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field

from app.schemas.objects import ObjectOut
from app.schemas.observations import ObservationOut


class JourneyStop(BaseModel):
    """A stay in one place: consecutive sightings by one camera at one location."""

    id: UUID = Field(description="The stop's first sighting")
    device_id: str | None = Field(description="None = manual capture")
    camera_name: str | None = None
    location: str | None = None
    first_seen: datetime
    last_seen: datetime = Field(description="Last time the camera still had it there")
    left_at: datetime | None = Field(
        default=None, description="When the camera recorded it as gone. None = no camera saw it leave."
    )
    sightings: int = 1
    look_alikes: int = Field(
        default=0, description="Others with the same name in the same picture; they can't be told apart"
    )
    observation: ObservationOut = Field(description="The stop's latest sighting (has the photo and box)")


class ObjectJourney(BaseModel):
    object: ObjectOut
    stops: list[JourneyStop] = Field(description="Oldest first")
