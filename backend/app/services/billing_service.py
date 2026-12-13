"""Membership plans: who may use Recall, and with which features.

- New accounts get a free trial with Business features (TRIAL_DAYS, 3 by default),
  no card needed. The trial starts the first time the account is seen.
- After the trial the account drops to the Free plan (a smaller feature set)
  until the user has a valid Whop membership for Home or Business. With
  FREE_TIER_ENABLED=false it is locked instead (402 plan_required on every data
  endpoint).
- Memberships arrive through Whop webhooks (membership.activated / .updated,
  payment.succeeded), or on demand via `sync_membership` after checkout.
- Checkout sessions carry `recall_user_id` in metadata; Whop copies it onto the
  membership and payment, which is how a purchase is tied to a Recall account.
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from app.core.config import Settings
from app.core.errors import (
    ConfigurationError,
    NotFoundError,
    PlanRequiredError,
    UpgradeRequiredError,
    WhopError,
)
from app.core.tiers import FEATURES, PAID_TIERS, TIER_ORDER, PaidTier, Tier, build_tiers, plan_ids, tier_for_plan
from app.repositories import Repositories
from app.repositories.base import Row, to_iso, utc_now_iso
from app.services.whop_client import WhopClient

logger = logging.getLogger(__name__)

VALID_STATUSES = {"active", "trialing"}
DEV_PREFIX = "dev:"
BILT_PREFIX = "bilt:"  # free with a Bilt Card (see bilt_service)
ACCESS_CACHE_SECONDS = 5.0  # every request checks access; keep it cheap

AccessState = Literal["trial", "free", "active", "locked"]


@dataclass(frozen=True)
class Access:
    state: AccessState
    tier: Tier | None  # None when locked
    trial_started_at: datetime
    trial_ends_at: datetime
    membership: Row | None


def _parse_time(value: Any) -> datetime | None:
    if value in (None, ""):
        return None
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(value, UTC)
    try:
        d = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=UTC)


def _still_current(row: Row) -> bool:
    end = _parse_time(row.get("current_period_end"))
    return end is not None and end > datetime.now(UTC)


def parse_membership(data: dict[str, Any]) -> dict[str, Any]:
    """Normalise a Whop membership object across API versions."""
    plan = data.get("plan") if isinstance(data.get("plan"), dict) else {}
    user = data.get("user") if isinstance(data.get("user"), dict) else {}
    period_end = (
        data.get("current_period_end") or data.get("renewal_period_end") or data.get("expires_at")
    )
    return {
        "id": data.get("id"),
        "status": str(data.get("status") or "").lower(),
        "plan_id": data.get("variant_id") or data.get("plan_id") or plan.get("id"),
        "whop_user_id": data.get("user_id") or user.get("id"),
        "metadata": data.get("metadata") or {},
        "current_period_end": _parse_time(period_end),
        "cancel_at_period_end": bool(data.get("cancel_at_period_end")),
        "manage_url": data.get("manage_url"),
    }


class BillingService:
    def __init__(self, settings: Settings, repos: Repositories, whop: WhopClient | None = None) -> None:
        self.settings = settings
        self.repos = repos
        self.whop = whop
        self.tiers = build_tiers(settings)
        self._cache: dict[str, tuple[float, Access]] = {}
        self._lock = threading.Lock()

    @property
    def enforced(self) -> bool:
        return self.settings.billing_enforced

    # --- access ------------------------------------------------------------------
    def _forget(self, user_id: str) -> None:
        with self._lock:
            self._cache.pop(user_id, None)

    def access(self, user_id: str) -> Access:
        now = time.monotonic()
        with self._lock:
            hit = self._cache.get(user_id)
        if hit and now - hit[0] < ACCESS_CACHE_SECONDS:
            return hit[1]
        result = self._compute_access(user_id)
        with self._lock:
            self._cache[user_id] = (now, result)
        return result

    def _compute_access(self, user_id: str) -> Access:
        started = _parse_time(self.repos.billing.trial_start(user_id, utc_now_iso())) or datetime.now(UTC)
        ends = started + timedelta(days=self.settings.trial_days)
        best: Row | None = None
        for row in self.repos.billing.memberships_for_user(user_id):
            if row["status"] not in VALID_STATUSES or row["tier"] not in PAID_TIERS:
                continue
            if str(row["membership_id"]).startswith(BILT_PREFIX) and not _still_current(row):
                continue  # a Bilt Card unlock lasts BILT_FREE_DAYS after each successful check
            if best is None or TIER_ORDER.index(row["tier"]) > TIER_ORDER.index(best["tier"]):
                best = row
        if best is not None:
            return Access("active", self.tiers[best["tier"]], started, ends, best)
        if datetime.now(UTC) < ends:
            return Access("trial", self.tiers["trial"], started, ends, None)
        if self.settings.free_tier_enabled:
            return Access("free", self.tiers["free"], started, ends, None)
        return Access("locked", None, started, ends, None)

    def require_access(self, user_id: str) -> None:
        """Raise 402 plan_required once the trial is over and no plan is active."""
        if not self.enforced:
            return
        if self.access(user_id).state == "locked":
            raise PlanRequiredError(
                f"Your {self.settings.trial_days:g}-day free trial has ended. Pick Home or Business to keep using Recall."
            )

    def has(self, user_id: str, feature: str) -> bool:
        if not self.enforced:
            return True
        tier = self.access(user_id).tier
        return bool(tier and tier.has(feature))

    def require(self, user_id: str, feature: str) -> None:
        if self.has(user_id, feature):
            return
        self.require_access(user_id)  # locked: say so, rather than "upgrade"
        label = FEATURES.get(feature, (feature, True))[0]
        needed = next((t for t in PAID_TIERS if self.tiers[t].has(feature)), None)
        name = self.tiers[needed].name if needed else "a higher plan"
        raise UpgradeRequiredError(f"{label} is part of the {name} plan.", needed)

    def billing_users(self) -> set[str]:
        return self.repos.billing.all_user_ids()

    # --- Whop -------------------------------------------------------------------------
    def plans_configured(self) -> dict[PaidTier, str]:
        return plan_ids(self.settings)

    async def create_checkout(self, user_id: str, tier: PaidTier) -> str:
        if self.whop is None:
            raise ConfigurationError("Whop is not configured (set WHOP_API_KEY in backend/.env).")
        plan_id = self.plans_configured().get(tier)
        if not plan_id:
            raise NotFoundError(f"No Whop plan is configured for {tier} (set WHOP_PLAN_{tier.upper()}_MONTHLY).")
        redirect = f"{self.settings.frontend_url}/plan?checkout=done"
        data = await self.whop.create_checkout(
            plan_id, {"recall_user_id": user_id, "recall_tier": tier}, redirect
        )
        if not data.get("purchase_url"):
            raise WhopError("Whop did not return a checkout link.")
        return data["purchase_url"]

    def apply_membership(self, data: dict[str, Any], user_hint: str | None = None) -> Row | None:
        """Store/refresh one Whop membership. Returns the stored row, or None if
        it can't be tied to a Recall user or a known plan."""
        m = parse_membership(data)
        if not m["id"]:
            return None
        existing = self.repos.billing.get_membership(m["id"])
        user_id = (
            m["metadata"].get("recall_user_id")
            or (existing or {}).get("user_id")
            or user_hint
        )
        tier = tier_for_plan(self.settings, m["plan_id"]) or m["metadata"].get("recall_tier")
        if not user_id or tier not in PAID_TIERS:
            logger.warning("Ignoring Whop membership %s (user=%s, plan=%s)", m["id"], user_id, m["plan_id"])
            return None
        row = {
            "membership_id": m["id"],
            "user_id": str(user_id),
            "tier": tier,
            "status": m["status"] or "unknown",
            "plan_id": m["plan_id"],
            "whop_user_id": m["whop_user_id"],
            "current_period_end": to_iso(m["current_period_end"]) if m["current_period_end"] else None,
            "cancel_at_period_end": m["cancel_at_period_end"],
            "manage_url": m["manage_url"],
            "updated_at": utc_now_iso(),
        }
        self.repos.billing.upsert_membership(row)
        self._forget(str(user_id))
        logger.info("Whop membership %s -> user %s: %s (%s)", m["id"], user_id, tier, row["status"])
        return row

    def handle_webhook_event(self, event_id: str, event: dict[str, Any]) -> str:
        """Apply a verified webhook. Returns what happened (for logs/tests)."""
        etype = str(event.get("type") or event.get("action") or "")
        if not self.repos.billing.mark_webhook(event_id, etype):
            return "duplicate"
        data = event.get("data") or {}
        if etype.startswith("membership.") or str(data.get("id", "")).startswith("mem_"):
            row = self.apply_membership(data)
            return f"membership {row['status']}" if row else "ignored"
        if etype == "payment.succeeded":
            return self._apply_payment(data)
        return "ignored"

    def _apply_payment(self, data: dict[str, Any]) -> str:
        """payment.succeeded: the plan is paid, so the membership it belongs to is
        active. Uses the payment's metadata (copied from checkout) for the user."""
        membership = data.get("membership") if isinstance(data.get("membership"), dict) else {}
        membership_id = data.get("membership_id") or membership.get("id")
        if not membership_id:
            return "ignored"
        plan = data.get("plan") if isinstance(data.get("plan"), dict) else {}
        merged = {
            **membership,
            "id": membership_id,
            "status": membership.get("status") or "active",
            "variant_id": membership.get("variant_id") or data.get("variant_id") or data.get("plan_id") or plan.get("id"),
            "metadata": membership.get("metadata") or data.get("metadata") or {},
            "user_id": membership.get("user_id") or data.get("user_id"),
        }
        row = self.apply_membership(merged)
        return f"membership {row['status']}" if row else "ignored"

    async def sync_membership(self, user_id: str, membership_id: str) -> Row:
        """Fetch a membership from Whop and apply it now (no waiting for the webhook)."""
        if self.whop is None:
            raise ConfigurationError("Whop is not configured (set WHOP_API_KEY in backend/.env).")
        data = await self.whop.retrieve_membership(membership_id)
        m = parse_membership(data)
        owner = m["metadata"].get("recall_user_id")
        existing = self.repos.billing.get_membership(m["id"] or membership_id)
        if (owner and owner != user_id) or (existing and existing["user_id"] != user_id):
            raise UpgradeRequiredError("That membership belongs to another account.", None)
        row = self.apply_membership(data, user_hint=user_id)
        self._forget(user_id)
        if row is None:
            raise NotFoundError("That membership isn't for a Recall plan.")
        return row

    # --- dev override -------------------------------------------------------------------
    def dev_override_allowed(self) -> bool:
        return not self.settings.is_production and self.settings.billing_dev_override

    def set_dev_state(self, user_id: str, state: Literal["trial", "locked", "home", "pro"]) -> None:
        """Demo controls: restart the trial, end it now, or fake a paid plan."""
        mid = f"{DEV_PREFIX}{user_id}"
        if state in PAID_TIERS:
            self.repos.billing.upsert_membership(
                {"membership_id": mid, "user_id": user_id, "tier": state, "status": "active", "updated_at": utc_now_iso()}
            )
        else:
            self.repos.billing.delete_membership(mid)
            now = datetime.now(UTC)
            start = now if state == "trial" else now - timedelta(days=self.settings.trial_days, seconds=1)
            self.repos.billing.set_trial_start(user_id, to_iso(start))
        self._forget(user_id)
