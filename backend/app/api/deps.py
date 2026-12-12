"""FastAPI dependencies that pull services from the app's container."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import Depends, Request

from app.core.auth import get_current_user_id
from app.core.container import Container
from app.services.billing_service import BillingService
from app.services.memory_service import MemoryService
from app.services.search_service import SearchService
from app.services.vision_service import VisionService
from app.services.watch_service import WatchService


def get_container(request: Request) -> Container:
    return request.app.state.container


def get_memory_service(request: Request) -> MemoryService:
    return get_container(request).require_memory()


def get_search_service(request: Request) -> SearchService:
    return get_container(request).require_search()


def get_watch_service(request: Request) -> WatchService:
    return get_container(request).require_watch()


def get_billing_service(request: Request) -> BillingService:
    return get_container(request).require_billing()


def get_vision_service(request: Request) -> VisionService:
    return get_container(request).vision


def get_user_id(user_id: Annotated[UUID, Depends(get_current_user_id)]) -> str:
    return str(user_id)


UserId = Annotated[str, Depends(get_user_id)]
Memory = Annotated[MemoryService, Depends(get_memory_service)]
Search = Annotated[SearchService, Depends(get_search_service)]
Vision = Annotated[VisionService, Depends(get_vision_service)]
Watch = Annotated[WatchService, Depends(get_watch_service)]
AppContainer = Annotated[Container, Depends(get_container)]
Billing = Annotated[BillingService, Depends(get_billing_service)]
