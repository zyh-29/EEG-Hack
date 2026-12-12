"""POST /api/search — natural-language questions about stored memories."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.deps import Search, UserId
from app.schemas.search import SearchRequest, SearchResponse

router = APIRouter(tags=["search"])


@router.post("/search", response_model=SearchResponse)
async def search(body: SearchRequest, user_id: UserId, service: Search) -> SearchResponse:
    return await service.search(user_id, body.query, timezone=body.timezone)
