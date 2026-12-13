"""Bilt in Recall.

Free with a Bilt Card (reachable after the trial ends, see deps.UNLOCKED_PREFIXES):
  GET  /api/bilt/status         sign-in, card check, free-until, cached member info
  POST /api/bilt/connect        Bilt sign-in URL (opens a listener on 127.0.0.1:45454)
  POST /api/bilt/check-card     run the Bilt Card check again
  POST /api/bilt/member         re-read points, home (lease/unit/rent) and offers
  POST /api/bilt/disconnect     forget the Bilt tokens
  POST /api/bilt/demo-cardholder  not in production: act as a Bilt Cardholder
  GET  /api/bilt/tools          the MCP's tools (to pin BILT_CARD_TOOL)

Restock with Bilt (Home):
  GET  /api/restock             consumables, how much is left, and the cart
  POST /api/restock/running-low mark an item running low (or not)
  POST /api/restock/checkout    open a Bilt Checkout session for a cart
  GET  /api/restock/orders      past Restock orders
  GET  /api/restock/orders/{id} refresh one order from Bilt (paid?)
"""

from __future__ import annotations

import asyncio
from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.api.deps import UserId, get_container
from app.services.restock import BY_ID

router = APIRouter(tags=["bilt"])


def _bilt(request: Request):
    return get_container(request).require_bilt()


def _restock(request: Request):
    return get_container(request).require_restock()


@router.get("/bilt/status")
async def bilt_status(request: Request, user_id: UserId) -> dict[str, Any]:
    return await asyncio.to_thread(_bilt(request).status, user_id)


@router.post("/bilt/connect")
async def bilt_connect(request: Request, user_id: UserId) -> dict[str, str]:
    # Not in a thread: the sign-in listener hands the code back to this event loop.
    return {"url": _bilt(request).start_connect(user_id)}


@router.post("/bilt/check-card")
async def bilt_check_card(request: Request, user_id: UserId) -> dict[str, Any]:
    bilt = _bilt(request)
    await bilt.check_card(user_id)
    return await asyncio.to_thread(bilt.status, user_id)


@router.post("/bilt/member")
async def bilt_member(request: Request, user_id: UserId) -> dict[str, Any]:
    bilt = _bilt(request)
    await bilt.member_info(user_id, force=True)
    return await asyncio.to_thread(bilt.status, user_id)


@router.post("/bilt/disconnect")
async def bilt_disconnect(request: Request, user_id: UserId) -> dict[str, Any]:
    bilt = _bilt(request)
    await asyncio.to_thread(bilt.disconnect, user_id)
    return await asyncio.to_thread(bilt.status, user_id)


class DemoRequest(BaseModel):
    on: bool


@router.post("/bilt/demo-cardholder")
async def bilt_demo(body: DemoRequest, request: Request, user_id: UserId) -> dict[str, Any]:
    bilt = _bilt(request)
    await asyncio.to_thread(bilt.set_demo, user_id, body.on)
    return await asyncio.to_thread(bilt.status, user_id)


@router.get("/bilt/tools")
async def bilt_tools(request: Request, user_id: UserId) -> list[dict[str, Any]]:
    return await _bilt(request).tool_names(user_id)


# --- Restock ------------------------------------------------------------------------------
@router.get("/restock")
async def restock_items(request: Request, user_id: UserId) -> dict[str, Any]:
    svc = _restock(request)
    items = await asyncio.to_thread(svc.items, user_id)
    return {
        "items": items,
        "lead_days": svc.settings.restock_lead_days,
        "checkout_configured": svc.settings.bilt_checkout_configured,
        "prices_are_placeholders": True,
    }


class RunningLowRequest(BaseModel):
    item: str
    low: bool = True


@router.post("/restock/running-low")
async def restock_running_low(body: RunningLowRequest, request: Request, user_id: UserId) -> dict[str, Any]:
    svc = _restock(request)
    await asyncio.to_thread(svc.set_running_low, user_id, body.item, body.low)
    return {"items": await asyncio.to_thread(svc.items, user_id)}


class CartLine(BaseModel):
    id: str
    quantity: int = Field(default=1, ge=1, le=20)


class CheckoutRequest(BaseModel):
    items: list[CartLine] = Field(min_length=1, max_length=len(BY_ID))
    source: Literal["camera", "simulator"] = "camera"


@router.post("/restock/checkout")
async def restock_checkout(body: CheckoutRequest, request: Request, user_id: UserId) -> dict[str, Any]:
    back = "/simulator/home" if body.source == "simulator" else "/restock"
    return await _restock(request).checkout(user_id, [(l.id, l.quantity) for l in body.items], body.source, back)


@router.get("/restock/orders")
async def restock_orders(request: Request, user_id: UserId) -> list[dict[str, Any]]:
    return await asyncio.to_thread(_restock(request).orders, user_id)


@router.get("/restock/orders/{session_id}")
async def restock_order(session_id: str, request: Request, user_id: UserId) -> dict[str, Any]:
    return await _restock(request).order(user_id, session_id)
