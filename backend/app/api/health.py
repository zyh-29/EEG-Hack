"""GET /api/health — reports real connectivity, never a hard-coded success."""

from __future__ import annotations

import logging
from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel

from app.api.deps import AppContainer

logger = logging.getLogger(__name__)
router = APIRouter(tags=["health"])

ComponentStatus = Literal["connected", "error", "not_configured"]


class HealthResponse(BaseModel):
    status: Literal["healthy", "degraded"]
    app_name: str
    version: str
    environment: str
    database: ComponentStatus
    storage: ComponentStatus
    storage_mode: str
    vision_mode: str
    llm_mode: str
    vision_status: str
    vision_error: str | None = None
    semantic_search: str = "off"  # off | not_loaded | ready | error
    item_recognition: str = "off"  # off | not_loaded | ready | error
    dev_auth: bool
    errors: list[str]


@router.get("/health", response_model=HealthResponse)
def health(container: AppContainer) -> HealthResponse:
    settings = container.settings
    errors = list(container.config_errors)

    database: ComponentStatus = "not_configured"
    if container.repos is not None:
        try:
            container.repos.ping()
            database = "connected"
        except Exception as exc:
            logger.warning("Database health check failed: %s", exc)
            database = "error"
            errors.append(f"database: {exc}")

    storage: ComponentStatus = "not_configured"
    if container.storage is not None:
        try:
            container.storage.ping()
            storage = "connected"
        except Exception as exc:
            logger.warning("Storage health check failed: %s", exc)
            storage = "error"
            errors.append(f"storage: {exc}")

    ok = database == "connected" and storage == "connected"
    return HealthResponse(
        status="healthy" if ok else "degraded",
        app_name=settings.app_name,
        version=settings.app_version,
        environment=settings.app_env,
        database=database,
        storage=storage,
        storage_mode=settings.storage_mode,
        vision_mode=settings.vision_mode,
        llm_mode=settings.llm_mode,
        vision_status=container.vision.status,
        vision_error=container.vision.error,
        semantic_search=container.matcher.status if container.matcher else "off",
        item_recognition=container.recognizer.status if container.recognizer else "off",
        dev_auth=settings.dev_auth_enabled,
        errors=errors,
    )
