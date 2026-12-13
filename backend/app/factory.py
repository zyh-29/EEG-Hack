"""FastAPI application factory (tests build isolated apps from here)."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api import (
    account,
    alerts,
    billing,
    camera,
    features,
    health,
    inventory,
    items,
    memories,
    objects,
    observations,
    search,
    space,
    stats,
    suggestions,
    watch,
)
from app.core.config import Settings, get_settings
from app.core.container import build_container
from app.core.errors import RecallError

logger = logging.getLogger("recall")


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    logging.basicConfig(
        level=settings.log_level.upper(),
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
    )

    container = build_container(settings)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        # Load detector weights in the background so the first frame isn't slow
        # and the server still starts instantly.
        def warm() -> None:
            container.vision.load()
            if container.matcher:
                container.matcher.load()
            if container.recognizer:
                container.recognizer.load()
                try:  # let the detector propose boxes for enrolled item names too
                    container.vision.add_classes(container.repos.items.distinct_names())
                except Exception:
                    logger.exception("Could not add enrolled items to the detector vocabulary")

        warmup = asyncio.create_task(asyncio.to_thread(warm))
        retention = (
            asyncio.create_task(_retention_loop(container, settings))
            if settings.watch_retention_days > 0
            else None
        )
        if container.inventory:
            container.inventory.start()
        yield
        warmup.cancel()
        if container.inventory:
            await container.inventory.close()
        if container.space:
            await container.space.close()
        if retention:
            retention.cancel()

    app = FastAPI(
        lifespan=lifespan,
        title=f"{settings.app_name} API",
        version=settings.app_version,
        description="Recall — a search engine for the physical world.",
        docs_url="/docs",
        redoc_url=None,
    )
    app.state.settings = settings
    app.state.container = container

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["*"],
        expose_headers=["X-Map-Version", "X-Lens-Mode", "X-Lens-RMS", "X-Frame-Received"],
    )

    @app.exception_handler(RecallError)
    async def _recall_error(_: Request, exc: RecallError) -> JSONResponse:
        if exc.status_code >= 500:
            logger.error("%s: %s", exc.code, exc.message)
        content = {"error": exc.code, "detail": exc.message}
        if hasattr(exc, "required_tier"):
            content["required_tier"] = exc.required_tier  # 402: which plan unlocks it
        return JSONResponse(status_code=exc.status_code, content=content)

    @app.exception_handler(Exception)
    async def _unhandled(_: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled error", exc_info=exc)
        return JSONResponse(
            status_code=500, content={"error": "internal_error", "detail": "Internal server error."}
        )

    for module in (
        health, stats, camera, watch, objects, memories, observations, search, items, alerts, space, inventory, billing, features, account, suggestions,
    ):  # fmt: skip
        app.include_router(module.router, prefix="/api")

    @app.get("/", include_in_schema=False)
    def root() -> dict[str, str]:
        return {"name": settings.app_name, "docs": "/docs", "health": "/api/health"}

    logger.info(
        "%s started (env=%s, storage=%s, vision=%s, llm=%s, dev_auth=%s)",
        settings.app_name,
        settings.app_env,
        settings.storage_mode,
        settings.vision_mode,
        settings.llm_mode,
        settings.dev_auth_enabled,
    )
    return app


RETENTION_INTERVAL_SECONDS = 3600


def prune_once(container, settings) -> int:
    """One retention pass (WATCH_RETENTION_DAYS) over every user with a camera or a plan."""
    from datetime import UTC, datetime, timedelta

    if not settings.watch_retention_days:
        return 0
    users = {k[0] for k in container.watch._devices}
    if settings.dev_auth_enabled:
        users.add(str(settings.dev_user_id))
    if container.billing:
        users |= container.billing.billing_users()
    cutoff = datetime.now(UTC) - timedelta(days=settings.watch_retention_days)
    return sum(container.memory.prune_watch_frames(user_id, cutoff) for user_id in users)


async def _retention_loop(container, settings) -> None:
    log = logging.getLogger("recall.retention")
    while True:
        try:
            removed = await asyncio.to_thread(prune_once, container, settings)
            if removed:
                log.info("Retention: deleted %d Watch frame(s) older than %d day(s)", removed, settings.watch_retention_days)
        except Exception:
            log.exception("Retention pass failed")
        await asyncio.sleep(RETENTION_INTERVAL_SECONDS)
