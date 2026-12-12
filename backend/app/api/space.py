"""Live 3D model of the surroundings (the Space page)."""

from __future__ import annotations

from fastapi import APIRouter, Response, status

from app.api.deps import Space, UserId
from app.schemas.space import SpaceState

router = APIRouter(prefix="/space", tags=["space"])


@router.get("", response_model=SpaceState)
async def space_state(user_id: UserId, space: Space) -> SpaceState:
    """Cameras, people and objects in 3D. Poll it: the model updates only while
    this is being requested. Nothing is stored."""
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


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
async def reset_space(user_id: UserId, space: Space) -> Response:
    """Throw the model away and rebuild it from what the cameras see now."""
    space.reset(user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
