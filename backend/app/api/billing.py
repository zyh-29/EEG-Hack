"""Membership plans sold through Whop.

  GET  /api/billing/plans      the three plans and what they include
  GET  /api/billing/me         current plan, usage and limits
  POST /api/billing/checkout   Whop checkout link for a plan
  POST /api/billing/sync       pull a membership from Whop right after paying
  POST /api/billing/webhook    Whop webhooks (membership.activated / .updated)
  POST /api/billing/dev-tier   development only: switch plan without paying
  GET/PUT/DELETE /api/watchlist[/{name}]   objects the camera watches
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Path, Request, Response, status
from pydantic import BaseModel, Field

from app.api.deps import AppContainer, Billing, UserId
from app.core.errors import ConfigurationError, InvalidImageError, NotFoundError
from app.core.tiers import FEATURES, TIER_ORDER, Tier
from app.services.whop_client import verify_webhook

logger = logging.getLogger(__name__)
router = APIRouter(tags=["billing"])

TierName = Literal["free", "home", "pro"]
PaidTier = Literal["home", "pro"]


class PlanOut(BaseModel):
    id: TierName
    level: int
    name: str
    tagline: str
    price_monthly: str | None
    price_yearly: str | None
    purchasable: list[Literal["monthly", "yearly"]]
    max_cameras: int | None
    max_objects: int | None
    questions_per_day: int | None
    questions_per_week: int | None
    history_days: int | None
    manual_watchlist: bool
    features: list[str]
    highlights: list[str]


class QuestionUsageOut(BaseModel):
    today: int
    this_week: int
    day_limit: int | None
    week_limit: int | None
    next_reset: datetime | None


class MembershipOut(BaseModel):
    id: str
    source: Literal["whop", "dev"]
    status: str
    current_period_end: datetime | None = None
    cancel_at_period_end: bool = False
    manage_url: str | None = None


class BillingStatus(BaseModel):
    plan: PlanOut
    membership: MembershipOut | None
    questions: QuestionUsageOut
    watchlist: list[str]
    watchlist_limit: int | None
    enforced: bool
    whop_configured: bool
    dev_override: bool
    features: dict[str, str]  # feature -> label (all known features)
    coming_soon: list[str]


def plan_out(t: Tier, billing) -> PlanOut:
    configured = billing.plans_configured()
    return PlanOut(
        id=t.id,
        level=t.level,
        name=t.name,
        tagline=t.tagline,
        price_monthly=t.price_monthly,
        price_yearly=t.price_yearly,
        purchasable=[p for p in ("monthly", "yearly") if (t.id, p) in configured],
        max_cameras=t.max_cameras,
        max_objects=t.max_objects,
        questions_per_day=t.questions_per_day,
        questions_per_week=t.questions_per_week,
        history_days=t.history_days,
        manual_watchlist=t.manual_watchlist,
        features=sorted(t.features),
        highlights=list(t.highlights),
    )


@router.get("/billing/plans", response_model=list[PlanOut])
async def plans(billing: Billing) -> list[PlanOut]:
    return [plan_out(billing.tiers[t], billing) for t in TIER_ORDER]


def _status(billing, user_id: str) -> BillingStatus:
    tier = billing.tier(user_id)
    m = billing.active_membership(user_id)
    usage = billing.question_usage(user_id)
    return BillingStatus(
        plan=plan_out(tier, billing),
        membership=(
            MembershipOut(
                id=m["membership_id"],
                source="dev" if m["membership_id"].startswith("dev:") else "whop",
                status=m["status"],
                current_period_end=m.get("current_period_end"),
                cancel_at_period_end=bool(m.get("cancel_at_period_end")),
                manage_url=m.get("manage_url"),
            )
            if m
            else None
        ),
        questions=QuestionUsageOut(
            today=usage.today,
            this_week=usage.this_week,
            day_limit=usage.day_limit,
            week_limit=usage.week_limit,
            next_reset=usage.next_reset,
        ),
        watchlist=billing.watchlist(user_id),
        watchlist_limit=tier.max_objects,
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
    tier: PaidTier
    period: Literal["monthly", "yearly"] = "monthly"


class CheckoutResponse(BaseModel):
    url: str


@router.post("/billing/checkout", response_model=CheckoutResponse)
async def checkout(body: CheckoutRequest, user_id: UserId, billing: Billing) -> CheckoutResponse:
    """Creates a Whop checkout configuration tagged with this user; open `url` to pay."""
    return CheckoutResponse(url=await billing.create_checkout(user_id, body.tier, body.period))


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
    tier: TierName


@router.post("/billing/dev-tier", response_model=BillingStatus)
async def dev_tier(body: DevTierRequest, user_id: UserId, billing: Billing) -> BillingStatus:
    """Development only: switch plan without paying (demo fallback)."""
    if not billing.dev_override_allowed():
        raise ConfigurationError("Switching plans without paying is only available in development.")
    await asyncio.to_thread(billing.set_dev_tier, user_id, body.tier)
    return await asyncio.to_thread(_status, billing, user_id)


# --- watchlist ---------------------------------------------------------------
WatchName = Annotated[str, Path(min_length=1, max_length=60)]


class WatchlistOut(BaseModel):
    names: list[str]
    limit: int | None
    manual: bool  # True: only these objects are tracked
    suggestions: list[str]  # names the detector knows


def _norm(name: str) -> str:
    return " ".join(name.split()).lower()


def _watchlist(billing, container, user_id: str) -> WatchlistOut:
    tier = billing.tier(user_id)
    known = list(container.settings.vision_prompts.keys())
    try:
        known += [o["name"].lower() for o in container.repos.objects.list(user_id)]
    except Exception:
        pass
    return WatchlistOut(
        names=billing.watchlist(user_id),
        limit=tier.max_objects,
        manual=tier.manual_watchlist,
        suggestions=sorted(set(known)),
    )


@router.get("/watchlist", response_model=WatchlistOut)
async def get_watchlist(user_id: UserId, billing: Billing, container: AppContainer) -> WatchlistOut:
    return await asyncio.to_thread(_watchlist, billing, container, user_id)


@router.put("/watchlist/{name}", response_model=WatchlistOut)
async def add_watch(name: WatchName, user_id: UserId, billing: Billing, container: AppContainer) -> WatchlistOut:
    clean = _norm(name)
    await asyncio.to_thread(billing.add_to_watchlist, user_id, clean)
    await asyncio.to_thread(container.vision.add_classes, [clean])  # let the detector look for it
    return await asyncio.to_thread(_watchlist, billing, container, user_id)


@router.delete("/watchlist/{name}", response_model=WatchlistOut)
async def remove_watch(name: WatchName, user_id: UserId, billing: Billing, container: AppContainer) -> WatchlistOut:
    await asyncio.to_thread(billing.remove_from_watchlist, user_id, _norm(name))
    return await asyncio.to_thread(_watchlist, billing, container, user_id)
