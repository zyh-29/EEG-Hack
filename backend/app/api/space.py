"""Live 3D model of the surroundings (the Space page)."""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Response, status

from app.api.deps import AppContainer, Space, UserId
from app.schemas.space import RigCommand, SpaceState

router = APIRouter(prefix="/space", tags=["space"])


@router.get("", response_model=SpaceState)
async def space_state(user_id: UserId, space: Space) -> SpaceState:
    """Cameras, people and objects in 3D. Poll it: the model updates only while
    this is being requested. Debug recording requires explicit local opt-in."""
    return space.state(user_id)


@router.get("/surface")
async def space_surface(user_id: UserId, space: Space) -> Response:
    """Mapped surfaces as one triangle mesh (binary, see `pack_surface`). Fetch again
    when `map_version` changes."""
    version, data = space.surface(user_id)
    return Response(
        content=data,
        media_type="application/octet-stream",
        headers={"Cache-Control": "no-store", "X-Map-Version": str(version)},
    )


@router.get("/objects/{object_id}/paint")
async def object_paint(object_id: int, user_id: UserId, space: Space) -> Response:
    """A picture of one thing in the model, straightened (JPEG). Fetch again when
    its `paint` version changes."""
    data = await asyncio.to_thread(space.paint, user_id, object_id)
    if data is None:
        raise HTTPException(404, "No picture of this yet.")
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
async def reset_space(user_id: UserId, space: Space) -> Response:
    """Throw the model away and rebuild it from what the cameras see now."""
    space.reset(user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/rig")
async def calibration(command: RigCommand, user_id: UserId, space: Space, container: AppContainer):
    try:
        import cv2
        from app.services.space.rig import RigDraft
    except (ImportError, AttributeError) as exc:
        raise HTTPException(503, "Fixed rig requires OpenCV with ArUco support.") from exc
    env = command.environment_id
    session = space._session(user_id)
    async with session.calibration_lock:
        if command.action == "handheld":
            space.switch_mode(user_id)
            return dict(environment=env, cameras=[], rounds=0)
        repo = container.repos.calibrations
        draft = session.draft
        if draft is None or draft.environment != env:
            draft = session.draft = RigDraft(env, await asyncio.to_thread(repo.load, user_id, env))
        live = space.watch.rig_images(user_id, env)
        try:
            if command.action == "start":
                if not space.enabled:
                    raise ValueError("Enable SPACE_3D and VISION_MODE=yolo_world to start reconstruction.")
                space.switch_mode(user_id, env, draft.validated(live, command.height_m))
            elif command.action in ("lens", "reset_lens"):
                camera = next((c for c in live if c.device_id == command.device_id), None)
                if not camera:
                    raise ValueError("No recent fixed frame. Check Station, role and environment.")
                await asyncio.to_thread(draft.lens, camera, command.action == "reset_lens")
            elif command.action == "pose":
                profiles = await asyncio.to_thread(draft.shared, live, command.height_m)
                if profiles:
                    await asyncio.to_thread(repo.save, user_id, env, profiles)
                    draft.profiles = profiles
                    draft.pending = False
            return draft.status(live)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except cv2.error as exc:
            raise HTTPException(422, "Unusable calibration image. Check focus and board visibility.") from exc
