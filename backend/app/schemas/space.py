"""What the 3D view receives. Meters, y up, the floor (or lowest surface) at y = 0."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.inventory import ShelfState, StockStatus

SpaceStatus = Literal["off", "loading", "no_cameras", "searching", "live", "error"]
ScaleSource = Literal["objects", "assumed", "board", "landmarks", "measured"]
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
    camera_role: str | None = None
    environment_id: str | None = None
    online: bool = False
    receiving: bool = False
    resolution: tuple[int, int] | None = None
    sequence: int | None = None  # server publication sequence
    frame_sequence: int | None = None
    captured_at: datetime | None = None
    received_at: datetime | None = None
    age_s: float | None = None
    alignment_error: float | None = None
    calibration: str | None = None
    depth_scale: float | None = None
    scale_mad: float | None = None
    scale_change: float | None = None
    cross_error: float | None = None
    pose_error_px: float | None = None
    triangles: int = 0
    tracking: bool = False
    hint: str | None = Field(default=None, description="Automatic mode: why it isn't placed, and what to do")


class SpaceObject(BaseModel):
    id: int = Field(description="Stable while the object is tracked")
    name: str
    kind: Literal["person", "furniture", "item"]
    position: Vec3 = Field(description="Center of its base")
    size: Vec3 = Field(description="Width, height, depth")
    yaw: float = Field(description="Radians around y; the front faces +z at 0")
    velocity: Vec3 = (0.0, 0.0, 0.0)
    confidence: float
    spatial_score: float | None = Field(None, description="Heuristic multiview evidence for this round")
    visible: bool = Field(description="False: not in any camera's view now, shown where it was last seen")
    cameras: list[str] = Field(description="Cameras seeing it right now")
    seconds_since_seen: float = 0.0
    color: str | None = Field(default=None, description="Its main color, #rrggbb")
    paint: int = Field(default=0, description="Version of its picture (/space/objects/{id}/paint); 0: none")
    paint_face: Literal["top", "front"] | None = None
    on: str | None = Field(default=None, description="What it stands on: floor, table, bookshelf..., wall, hand, surface (not recognized)")


class SpaceWall(BaseModel):
    id: int
    start: tuple[float, float] = Field(description="x, z")
    end: tuple[float, float]


class SpaceTable(BaseModel):
    """A tabletop found in the scan that no detected table accounts for."""

    id: int
    position: Vec3
    size: Vec3
    yaw: float
    color: str | None = None
    inferred: bool = Field(default=False, description="Not scanned: holds up items seen at that height")


class SpaceLayout(BaseModel):
    """The tidy room read out of the scan."""

    yaw: float = Field(description="Heading of the room's walls, radians around y")
    floor_center: tuple[float, float]
    floor_size: tuple[float, float]
    floor_color: str | None = None
    walls: list[SpaceWall] = Field(default_factory=list)
    tables: list[SpaceTable] = Field(default_factory=list)


class SpaceCoverage(BaseModel):
    """Which directions around the room's middle have been scanned."""

    center: tuple[float, float] = Field(description="x, z of the room's middle")
    seen: list[bool] = Field(
        description="Equal slices around the middle; slice i spans bearings i to i + 1 times 2 pi / len, "
        "a bearing being the angle from +x toward +z"
    )
    reach: list[float] = Field(description="Meters from the middle to the room's edge, mid-slice")
    scanned: float = Field(description="Share of slices seen, 0-1")
    gap_bearing: float | None = Field(default=None, description="Middle of the widest unseen run, radians")
    gap_slices: int = 0


class SpaceShelf(BaseModel):
    """An Inventory shelf, where its camera sees it."""

    id: str
    product: str
    status: StockStatus | None = Field(default=None, description="None until first measured")
    level: int | None = Field(default=None, description="Percent full")
    state: ShelfState
    corners: tuple[Vec3, Vec3, Vec3, Vec3] = Field(
        description="Top left, top right, bottom right, bottom left as its camera sees it"
    )


class CameraHeight(BaseModel):
    """Automatic mode: one camera's tape-measured height above the floor, which
    gives the room its true size."""

    device_id: str = Field(min_length=1, max_length=200)
    height_m: float = Field(gt=0.1, le=5.0)


class CameraHeightCommand(BaseModel):
    device_id: str | None = Field(default=None, max_length=200, description="Leave out to forget every height")
    height_m: float | None = Field(default=None, gt=0.1, le=5.0, description="Leave out to forget this camera's")


class SpaceState(BaseModel):
    timing: dict | None = None
    experiment: dict | None = None
    distances: dict | None = None
    status: SpaceStatus
    message: str = ""
    map_version: int = 0
    mode: str = "handheld"
    environment_id: str | None = None
    scale_factor: float | None = None
    scale_objects: list[str] = Field(default_factory=list)
    floor_level: float | None = None
    world_up: Vec3 | None = None
    keyframes: int = 0
    placed_count: int = 0
    map_ms: float | None = None
    supports: list[SpaceTable] = Field(default_factory=list)
    scale_source: ScaleSource = "assumed"
    scale_references: int = Field(default=0, description="How many known-size objects the scale is based on")
    camera_heights: list[CameraHeight] = Field(default_factory=list, description="Automatic mode: measured camera heights")
    update_ms: float | None = None
    cameras: list[SpaceCamera] = Field(default_factory=list)
    objects: list[SpaceObject] = Field(default_factory=list)
    shelves: list[SpaceShelf] = Field(default_factory=list)
    layout: SpaceLayout | None = None
    coverage: SpaceCoverage | None = None


class ExperimentCommand(BaseModel):
    action: Literal["measure", "start", "stop", "reset", "json", "csv"]
    truth: dict[Literal["AB", "AC", "BC"], float] = Field(default_factory=dict)
    item: str | None = Field(default=None, min_length=1, max_length=100)
    point: tuple[float, float, float] | None = None
    model_config = {"allow_inf_nan": False}


class RigCommand(BaseModel):
    sync_mode: Literal["best", "synchronized", "strict"] | None = None
    revision: int | None = Field(default=None, ge=0)
    action: Literal["resume", "save", "discard", "restart", "status", "lens", "reset_lens", "pose", "start", "handheld"]
    environment_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    device_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,64}$")
    height_m: float = Field(default=0, ge=0, le=2.5, allow_inf_nan=False)
