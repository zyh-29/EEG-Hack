"""FastAPI dependencies that pull services from the app's container."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import Depends, Request

from app.core.auth import get_current_user_id
from app.core.container import Container
from app.services.billing_service import BillingService
from app.services.inventory_service import InventoryService
from app.services.memory_service import MemoryService
from app.services.search_service import SearchService
from app.services.space.space_service import SpaceService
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


def get_space_service(request: Request) -> SpaceService:
    return get_container(request).require_space()


def get_inventory_service(request: Request) -> InventoryService:
    return get_container(request).require_inventory()


def get_vision_service(request: Request) -> VisionService:
    return get_container(request).vision


# Reachable after the free trial ends without a plan: picking/paying for a plan,
# a Bilt Card (which can make it free), the account itself (incl. deleting it),
# and health checks.
UNLOCKED_PREFIXES = ("/api/billing", "/api/bilt", "/api/account", "/api/health")


def get_user_id(request: Request, user_id: Annotated[UUID, Depends(get_current_user_id)]) -> str:
    """The signed-in user. Once the free trial is over and no plan is active,
    every other endpoint answers 402 plan_required (the app is locked)."""
    uid = str(user_id)
    billing = get_container(request).billing
    if billing is not None and not request.url.path.startswith(UNLOCKED_PREFIXES):
        billing.require_access(uid)
    return uid


UserId = Annotated[str, Depends(get_user_id)]
Memory = Annotated[MemoryService, Depends(get_memory_service)]
Search = Annotated[SearchService, Depends(get_search_service)]
Vision = Annotated[VisionService, Depends(get_vision_service)]
Space = Annotated[SpaceService, Depends(get_space_service)]
Stock = Annotated[InventoryService, Depends(get_inventory_service)]
Watch = Annotated[WatchService, Depends(get_watch_service)]
AppContainer = Annotated[Container, Depends(get_container)]
Billing = Annotated[BillingService, Depends(get_billing_service)]
