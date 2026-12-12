"""POST /api/search — natural-language questions about stored memories."""

from __future__ import annotations

from fastapi import APIRouter

import asyncio

from app.api.deps import Billing, Search, UserId
from app.schemas.search import SearchRequest, SearchResponse

router = APIRouter(tags=["search"])


@router.post("/search", response_model=SearchResponse)
async def search(body: SearchRequest, user_id: UserId, service: Search, billing: Billing) -> SearchResponse:
    """Unlimited questions on every plan (and during the trial)."""
    semantic = await asyncio.to_thread(billing.has, user_id, "semantic_search")
    return await service.search(user_id, body.query, timezone=body.timezone, semantic=semantic)
