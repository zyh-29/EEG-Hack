"""Suggestions (Business plan): trending products that fit what the shop already sells."""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, Request

from app.api.deps import Billing, UserId, get_container
from app.schemas.suggestions import ProfilePreview, RunMode, SuggestionRequest, SuggestionRun
from app.services.suggestion_service import SuggestionService

router = APIRouter(prefix="/suggestions", tags=["suggestions"])


def get_suggestion_service(request: Request) -> SuggestionService:
    return get_container(request).require_suggestions()


Suggest = Annotated[SuggestionService, Depends(get_suggestion_service)]


@router.get("/profile", response_model=ProfilePreview)
async def profile(user_id: UserId, billing: Billing, service: Suggest) -> ProfilePreview:
    """What kind of shop the cameras think this is (no store sites are read)."""
    await asyncio.to_thread(billing.require, user_id, "suggestions")
    return await service.preview(user_id)


@router.post("/profile", response_model=ProfilePreview)
async def profile_for(body: SuggestionRequest, user_id: UserId, billing: Billing, service: Suggest) -> ProfilePreview:
    """The profile for products a client sends (e.g. the store simulator's shelves)."""
    await asyncio.to_thread(billing.require, user_id, "suggestions")
    return await service.preview(user_id, body)


@router.post("/run", response_model=SuggestionRun, status_code=202)
async def run(user_id: UserId, billing: Billing, service: Suggest, body: SuggestionRequest | None = None) -> SuggestionRun:
    """Start a run. It works in the background; poll GET /suggestions/{id}.
    Without a body it reads the cameras; the store simulator sends its shelves.
    body.mode picks the job: "restock", "trending" or "all" (both)."""
    await asyncio.to_thread(billing.require, user_id, "suggestions")
    return await service.start(user_id, body)


@router.get("/latest", response_model=SuggestionRun | None)
async def latest(
    user_id: UserId, billing: Billing, service: Suggest, mode: RunMode | None = None
) -> SuggestionRun | None:
    """The newest run, or the newest of one kind (?mode=restock or ?mode=trending)."""
    await asyncio.to_thread(billing.require, user_id, "suggestions")
    return await asyncio.to_thread(service.latest, user_id, mode)


@router.get("/{run_id}", response_model=SuggestionRun)
async def get_run(run_id: str, user_id: UserId, billing: Billing, service: Suggest) -> SuggestionRun:
    await asyncio.to_thread(billing.require, user_id, "suggestions")
    return await asyncio.to_thread(service.get, user_id, run_id)
