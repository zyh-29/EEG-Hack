"""Watch mode: a camera streams ~1 frame/s; only real changes are stored."""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, File, Form, Query, Response, UploadFile, status

from app.api.deps import AppContainer, UserId, Watch
from app.schemas.watch import WatchFrameResponse, WatchStatus
from app.utils.image_processing import validate_image

router = APIRouter(prefix="/watch", tags=["watch"])

DeviceId = Annotated[str, Form(pattern=r"^[A-Za-z0-9_-]{1,64}$")]
DeviceQuery = Annotated[str, Query(pattern=r"^[A-Za-z0-9_-]{1,64}$")]


@router.post("/frame", response_model=WatchFrameResponse)
async def watch_frame(
    user_id: UserId,
    watch: Watch,
    container: AppContainer,
    image: Annotated[UploadFile, File(description="Current camera frame (JPEG/PNG/WebP)")],
    device_id: DeviceId = "default",
    location_name: Annotated[str | None, Form(max_length=120)] = None,
) -> WatchFrameResponse:
    """Send every frame here (about 1/s). Cheap unless the scene changed."""
    max_bytes = container.settings.max_upload_bytes
    data = await image.read(max_bytes + 1)
    validated = await asyncio.to_thread(validate_image, data, max_bytes)
    location = " ".join((location_name or "").split()) or None
    return await watch.process(user_id, device_id, validated, location)


@router.get("/status", response_model=WatchStatus)
async def watch_status(user_id: UserId, watch: Watch, device_id: DeviceQuery = "default") -> WatchStatus:
    return watch.status(user_id, device_id)


@router.delete("/state", status_code=status.HTTP_204_NO_CONTENT)
async def reset_watch(user_id: UserId, watch: Watch, device_id: DeviceQuery = "default") -> Response:
    """Forget the tracked scene; the next frame becomes a new baseline."""
    watch.reset(user_id, device_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
