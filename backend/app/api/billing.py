"""Membership plans sold through Whop.

  GET  /api/billing/plans      Free (when on), Home and Business (monthly) and what they include
  GET  /api/billing/me         trial / free / active plan / locked, and the membership
  POST /api/billing/checkout   Whop checkout link for a plan (card entered on Whop)
  POST /api/billing/sync       pull a membership from Whop right after paying
  POST /api/billing/webhook    Whop webhooks (membership.*, payment.succeeded)
  POST /api/billing/dev-tier   not in production: restart/end the trial or fake a plan

These stay reachable after the trial ends (see deps.UNLOCKED_PREFIXES).
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.api.deps import AppContainer, Billing, UserId
from app.core.errors import ConfigurationError, InvalidImageError
from app.core.tiers import FEATURES, PAID_TIERS, Tier
from app.services.whop_client import verify_webhook

logger = logging.getLogger(__name__)
router = APIRouter(tags=["billing"])


class PlanOut(BaseModel):
    id: Literal["free", "trial", "home", "pro"]
    level: int
    name: str
    tagline: str
    price_monthly: str | None
    purchasable: bool  # a Whop plan id is configured for it
    features: list[str]
    highlights: list[str]


class MembershipOut(BaseModel):
    id: str
    source: Literal["whop", "dev", "bilt"]
    status: str
    current_period_end: datetime | None = None
    cancel_at_period_end: bool = False
    manage_url: str | None = None


class BillingStatus(BaseModel):
    state: Literal["trial", "free", "active", "locked"]
    plan: PlanOut | None  # None when locked
    trial_days: float
    trial_ends_at: datetime
    membership: MembershipOut | None
    enforced: bool
    whop_configured: bool
    dev_override: bool
    features: dict[str, str]  # feature -> label (all known features)
    coming_soon: list[str]


def plan_out(t: Tier, billing) -> PlanOut:
    return PlanOut(
        id=t.id,
        level=t.level,
        name=t.name,
        tagline=t.tagline,
        price_monthly=t.price_monthly,
        purchasable=t.id in billing.plans_configured(),
        features=sorted(t.features),
        highlights=list(t.highlights),
    )


@router.get("/billing/plans", response_model=list[PlanOut])
async def plans(billing: Billing) -> list[PlanOut]:
    shown = ("free", *PAID_TIERS) if billing.settings.free_tier_enabled else PAID_TIERS
    return [plan_out(billing.tiers[t], billing) for t in shown]


def _status(billing, user_id: str) -> BillingStatus:
    a = billing.access(user_id)
    m = a.membership
    return BillingStatus(
        state=a.state if billing.enforced else "active",
        plan=plan_out(a.tier, billing) if a.tier else None,
        trial_days=billing.settings.trial_days,
        trial_ends_at=a.trial_ends_at,
        membership=(
            MembershipOut(
                id=m["membership_id"],
                source=(
                    "dev" if m["membership_id"].startswith("dev:")
                    else "bilt" if m["membership_id"].startswith("bilt:")
                    else "whop"
                ),
                status=m["status"],
                current_period_end=m.get("current_period_end"),
                cancel_at_period_end=bool(m.get("cancel_at_period_end")),
                manage_url=m.get("manage_url"),
            )
            if m
            else None
        ),
        enforced=billing.enforced,
        whop_configured=billing.whop is not None,
        dev_override=billing.dev_override_allowed(),
        features={k: v[0] for k, v in FEATURES.items()},
        coming_soon=[k for k, v in FEATURES.items() if not v[1]],
    )


@router.get("/billing/me", response_model=BillingStatus)
async def me(user_id: UserId, billing: Billing) -> BillingStatus:
    return await asyncio.to_thread(_status, billing, user_id)


class CheckoutRequest(BaseModel):
    tier: Literal["home", "pro"]


class CheckoutResponse(BaseModel):
    url: str


@router.post("/billing/checkout", response_model=CheckoutResponse)
async def checkout(body: CheckoutRequest, user_id: UserId, billing: Billing) -> CheckoutResponse:
    """Creates a Whop checkout configuration tagged with this user; open `url` to pay."""
    return CheckoutResponse(url=await billing.create_checkout(user_id, body.tier))


class SyncRequest(BaseModel):
    membership_id: str = Field(pattern=r"^mem_[A-Za-z0-9]+$")


@router.post("/billing/sync", response_model=BillingStatus)
async def sync(body: SyncRequest, user_id: UserId, billing: Billing) -> BillingStatus:
    """Confirm a purchase straight from Whop (useful when webhooks can't reach a laptop)."""
    await billing.sync_membership(user_id, body.membership_id)
    return await asyncio.to_thread(_status, billing, user_id)


@router.post("/billing/webhook", include_in_schema=False)
async def webhook(request: Request, container: AppContainer) -> dict[str, str]:
    """Whop calls this on membership/payment changes. Signature-checked; no user auth."""
    billing = container.require_billing()
    body = await request.body()
    event_id = verify_webhook(container.settings.whop_webhook_secret, request.headers, body)
    try:
        event = json.loads(body)
    except ValueError as exc:
        raise InvalidImageError("Webhook body is not JSON.") from exc
    result = await asyncio.to_thread(billing.handle_webhook_event, event_id, event)
    logger.info("Whop webhook %s (%s): %s", event_id, event.get("type"), result)
    return {"result": result}


class DevTierRequest(BaseModel):
    # trial = restart the free trial now, locked = end it now (-> Free plan, or
    # locked when the Free plan is off), home/pro = fake a paid plan
    tier: Literal["trial", "locked", "home", "pro"]


@router.post("/billing/dev-tier", response_model=BillingStatus)
async def dev_tier(body: DevTierRequest, user_id: UserId, billing: Billing) -> BillingStatus:
    """Not in production: demo controls for the trial and plans, no payment."""
    if not billing.dev_override_allowed():
        raise ConfigurationError("Switching plans without paying is turned off on this server.")
    await asyncio.to_thread(billing.set_dev_state, user_id, body.tier)
    return await asyncio.to_thread(_status, billing, user_id)
