"""Watch mode: a camera streams ~1 frame/s; only real changes are stored."""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, File, Form, Path, Query, Response, UploadFile, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.api.deps import AppContainer, Billing, UserId, Watch
from app.core.errors import NotFoundError
from app.schemas.watch import CameraList, WatchFrameResponse, WatchStatus
from app.utils.image_processing import validate_image

router = APIRouter(prefix="/watch", tags=["watch"])

DeviceId = Annotated[str, Form(pattern=r"^[A-Za-z0-9_-]{1,64}$")]
DeviceQuery = Annotated[str, Query(pattern=r"^[A-Za-z0-9_-]{1,64}$")]
# browser = the Camera page, station = phone-as-camera, stream = IP/RTSP feed script
CameraKind = Annotated[str, Form(pattern=r"^(browser|station|stream)$")]


@router.post("/frame", response_model=WatchFrameResponse)
async def watch_frame(
    user_id: UserId,
    billing: Billing,
    watch: Watch,
    container: AppContainer,
    image: Annotated[UploadFile, File(description="Current camera frame (JPEG/PNG/WebP)")],
    device_id: DeviceId = "default",
    location_name: Annotated[str | None, Form(max_length=120)] = None,
    camera_name: Annotated[str | None, Form(max_length=60)] = None,
    camera_kind: CameraKind = "browser",
) -> WatchFrameResponse:
    """Send every frame here (about 1/s). Cheap unless the scene changed.
    The plan limits how many cameras run at once and which kinds are allowed."""
    await asyncio.to_thread(
        billing.check_camera, user_id, device_id, camera_kind, watch.active_devices(user_id)
    )
    max_bytes = container.settings.max_upload_bytes
    data = await image.read(max_bytes + 1)
    validated = await asyncio.to_thread(validate_image, data, max_bytes)
    location = " ".join((location_name or "").split()) or None
    name = " ".join((camera_name or "").split()) or None
    return await watch.process(user_id, device_id, validated, location, name)


class LiveFrameResponse(BaseModel):
    live_viewer: bool


@router.post("/live-frame", response_model=LiveFrameResponse)
async def live_frame(
    user_id: UserId,
    watch: Watch,
    container: AppContainer,
    image: Annotated[UploadFile, File(description="Small JPEG for the live view")],
    device_id: DeviceId = "default",
) -> LiveFrameResponse:
    """Extra frames for the live view while someone watches (~10/s). Not
    analyzed or stored. `live_viewer: false` means: stop sending these."""
    max_bytes = container.settings.max_upload_bytes
    data = await image.read(max_bytes + 1)
    validated = await asyncio.to_thread(validate_image, data, max_bytes)
    return LiveFrameResponse(live_viewer=watch.live_frame(user_id, device_id, validated))


BOUNDARY = "recallframe"


@router.get("/cameras/{device_id}/stream")
async def camera_stream(
    user_id: UserId,
    watch: Watch,
    device_id: Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{1,64}$")],
) -> StreamingResponse:
    """Live view as an MJPEG stream: every new frame is pushed as soon as it
    arrives (an <img> plays it directly). People blurred if enabled; nothing stored."""
    if watch.live_state(user_id, device_id) is None:
        raise NotFoundError("This camera isn't sending frames.")

    async def parts():
        async for jpeg in watch.stream(user_id, device_id):
            yield (
                f"--{BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: {len(jpeg)}\r\n\r\n".encode()
                + jpeg
                + b"\r\n"
            )

    return StreamingResponse(
        parts(),
        media_type=f"multipart/x-mixed-replace; boundary={BOUNDARY}",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.get("/status", response_model=WatchStatus)
async def watch_status(user_id: UserId, watch: Watch, device_id: DeviceQuery = "default") -> WatchStatus:
    return watch.status(user_id, device_id)


@router.delete("/state", status_code=status.HTTP_204_NO_CONTENT)
async def reset_watch(user_id: UserId, watch: Watch, device_id: DeviceQuery = "default") -> Response:
    """Forget the tracked scene; the next frame becomes a new baseline."""
    watch.reset(user_id, device_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/cameras", response_model=CameraList)
async def list_cameras(user_id: UserId, watch: Watch) -> CameraList:
    """Every camera that has sent frames since the backend started."""
    return watch.cameras(user_id)


@router.get("/cameras/{device_id}/preview")
async def camera_preview(
    user_id: UserId,
    watch: Watch,
    device_id: Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{1,64}$")],
) -> Response:
    """Latest analyzed view (people blurred). Not stored; held in memory only."""
    data = watch.preview(user_id, device_id)
    if data is None:
        raise NotFoundError("No preview yet for this camera.")
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.get("/cameras/{device_id}/live")
async def camera_live(
    user_id: UserId,
    watch: Watch,
    device_id: Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{1,64}$")],
) -> Response:
    """Newest frame from this camera (people blurred). Memory only, never stored.
    Polling this also asks the camera to send frames faster while you watch."""
    data = await watch.live(user_id, device_id)
    if data is None:
        raise NotFoundError("No live frame from this camera yet.")
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.delete("/cameras/{device_id}", status_code=status.HTTP_204_NO_CONTENT)
async def forget_camera(
    user_id: UserId,
    watch: Watch,
    device_id: Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{1,64}$")],
) -> Response:
    """Remove a camera from the list. Memories it stored are kept."""
    watch.forget(user_id, device_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
