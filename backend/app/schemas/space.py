"""What the 3D view receives. Meters, y up, the floor (or lowest surface) at y = 0."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

SpaceStatus = Literal["off", "loading", "no_cameras", "searching", "live", "error"]
ScaleSource = Literal["objects", "assumed"]
Vec3 = tuple[float, float, float]


class SpaceCamera(BaseModel):
    device_id: str
    name: str | None = None
    location_name: str | None = None
    placed: bool = Field(description="Its position in the model is known and verified")
    matched_with: list[str] = Field(default_factory=list, description="Other cameras sharing its view")
    position: Vec3 | None = None
    right: Vec3 | None = Field(default=None, description="Camera axes in the model")
    up: Vec3 | None = None
    forward: Vec3 | None = None
    fov_y: float | None = Field(default=None, description="Vertical field of view, degrees")
    aspect: float | None = None
    moving: bool = False


class SpaceObject(BaseModel):
    id: int = Field(description="Stable while the object is tracked")
    name: str
    kind: Literal["person", "furniture", "item"]
    position: Vec3 = Field(description="Center of its base")
    size: Vec3 = Field(description="Width, height, depth")
    yaw: float = Field(description="Radians around y; the front faces +z at 0")
    velocity: Vec3 = (0.0, 0.0, 0.0)
    confidence: float
    visible: bool = Field(description="False: not in any camera's view now, shown where it was last seen")
    cameras: list[str] = Field(description="Cameras seeing it right now")
    seconds_since_seen: float = 0.0


class SpaceState(BaseModel):
    status: SpaceStatus
    message: str = ""
    map_version: int = 0
    scale_source: ScaleSource = "assumed"
    scale_references: int = Field(default=0, description="How many known-size objects the scale is based on")
    update_ms: float | None = None
    cameras: list[SpaceCamera] = Field(default_factory=list)
    objects: list[SpaceObject] = Field(default_factory=list)
