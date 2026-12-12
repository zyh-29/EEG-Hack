"""DELETE /api/account: permanently delete the signed-in user and all their data."""

from __future__ import annotations

from fastapi import APIRouter, status

from app.api.deps import AppContainer, UserId

router = APIRouter(tags=["account"])


@router.delete("/account", status_code=status.HTTP_204_NO_CONTENT)
async def delete_account(user_id: UserId, container: AppContainer) -> None:
    await container.require_account().delete(user_id)
