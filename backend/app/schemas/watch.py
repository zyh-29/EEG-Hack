from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.observations import BoundingBox, FrameOut

WatchPhase = Literal["baseline", "idle", "motion", "settling", "analyzed", "busy"]
ChangeKind = Literal["appeared", "moved", "disappeared"]


class ChangeEvent(BaseModel):
    kind: ChangeKind
    object_name: str
    location: str | None = None
    previous_location: str | None = None
    confidence: float | None = None
    bounding_box: BoundingBox | None = None


class TrackedObjectOut(BaseModel):
    name: str
    confidence: float
    location: str | None = None
    bounding_box: BoundingBox


class WatchFrameResponse(BaseModel):
    device_id: str
    phase: WatchPhase
    motion: float = Field(description="Mean pixel change vs. previous frame (0-255)")
    analyzed: bool = Field(description="True if the detector ran on this frame")
    stored: bool = Field(description="True if a change was saved to memory")
    person_present: bool = False
    changes: list[ChangeEvent] = Field(default_factory=list)
    scene: list[TrackedObjectOut] = Field(default_factory=list)
    frame: FrameOut | None = None
    vision_mode: str
    vision_status: str
    message: str = ""
    live_viewer: bool = Field(
        default=False, description="Someone is watching this camera live; send frames faster"
    )


class WatchStatus(BaseModel):
    device_id: str
    active: bool
    phase: WatchPhase | None = None
    scene: list[TrackedObjectOut] = Field(default_factory=list)
    seconds_since_analysis: float | None = None


class CameraOut(BaseModel):
    """One watching camera (phone browser or CCTV/IP stream) as the backend sees it."""

    device_id: str
    name: str | None = None
    location_name: str | None = None
    online: bool = Field(description="A frame arrived in the last online_seconds")
    phase: WatchPhase | None = None
    last_seen: datetime | None = None
    last_analysis: datetime | None = None
    last_change: datetime | None = None
    frames_received: int = 0
    changes_stored: int = 0
    person_present: bool = False
    scene: list[TrackedObjectOut] = Field(default_factory=list)
    has_preview: bool = False


class CameraList(BaseModel):
    cameras: list[CameraOut]
    online_seconds: int
