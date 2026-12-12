"""Membership tiers: who is on which plan, and what they may do.

- The user's tier is the highest tier among their valid Whop memberships
  (status active/trialing), Free otherwise.
- Memberships arrive through Whop webhooks (membership.activated / .updated),
  or on demand via `sync_membership` right after checkout.
- Checkout sessions carry `recall_user_id` in metadata; Whop copies it onto the
  membership, which is how a payment is tied to a Recall account.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from app.core.config import Settings
from app.core.errors import ConfigurationError, NotFoundError, UpgradeRequiredError, WhopError
from app.core.tiers import (
    FEATURES,
    TIER_ORDER,
    Period,
    Tier,
    TierId,
    build_tiers,
    cheapest_tier_with,
    plan_ids,
    tier_for_plan,
)
from app.repositories import Repositories
from app.repositories.base import Row, to_iso, utc_now_iso
from app.services.whop_client import WhopClient

logger = logging.getLogger(__name__)

VALID_STATUSES = {"active", "trialing"}
DEV_PREFIX = "dev:"


@dataclass
class QuestionUsage:
    today: int
    this_week: int
    day_limit: int | None
    week_limit: int | None
    next_reset: datetime | None  # when the next question frees up, if blocked

    @property
    def blocked(self) -> bool:
        return (self.day_limit is not None and self.today >= self.day_limit) or (
            self.week_limit is not None and self.this_week >= self.week_limit
        )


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

    # --- tier ----------------------------------------------------------------
    def _valid_rows(self, user_id: str) -> list[Row]:
        return [r for r in self.repos.billing.memberships_for_user(user_id) if r["status"] in VALID_STATUSES]

    def tier(self, user_id: str) -> Tier:
        best: TierId = "free"
        for row in self._valid_rows(user_id):
            if row["tier"] in self.tiers and TIER_ORDER.index(row["tier"]) > TIER_ORDER.index(best):
                best = row["tier"]
        return self.tiers[best]

    def active_membership(self, user_id: str) -> Row | None:
        tier = self.tier(user_id)
        for row in self._valid_rows(user_id):
            if row["tier"] == tier.id:
                return row
        return None

    @property
    def enforced(self) -> bool:
        return self.settings.billing_enforced

    def has(self, user_id: str, feature: str) -> bool:
        return not self.enforced or self.tier(user_id).has(feature)

    def require(self, user_id: str, feature: str) -> None:
        if self.has(user_id, feature):
            return
        needed = cheapest_tier_with(self.tiers, feature)
        label = FEATURES.get(feature, (feature, True))[0]
        name = self.tiers[needed].name if needed else "a higher plan"
        raise UpgradeRequiredError(f"{label} is part of the {name} plan. Upgrade to use it.", needed)

    def _next_tier_up(self, user_id: str) -> TierId | None:
        level = TIER_ORDER.index(self.tier(user_id).id)
        return TIER_ORDER[level + 1] if level + 1 < len(TIER_ORDER) else None

    # --- questions -------------------------------------------------------------
    def question_usage(self, user_id: str) -> QuestionUsage:
        tier = self.tier(user_id)
        now = datetime.now(UTC)
        day_ago, week_ago = now - timedelta(days=1), now - timedelta(days=7)
        times = [_parse_time(t) for t in self.repos.billing.question_times_since(user_id, to_iso(week_ago))]
        times = [t for t in times if t]
        today = [t for t in times if t >= day_ago]
        usage = QuestionUsage(len(today), len(times), tier.questions_per_day, tier.questions_per_week, None)
        resets: list[datetime] = []
        if usage.day_limit is not None and usage.today >= usage.day_limit and today:
            resets.append(today[len(today) - usage.day_limit] + timedelta(days=1))
        if usage.week_limit is not None and usage.this_week >= usage.week_limit and times:
            resets.append(times[len(times) - usage.week_limit] + timedelta(days=7))
        usage.next_reset = max(resets) if resets else None
        return usage

    def check_question(self, user_id: str) -> None:
        if not self.enforced:
            return
        usage = self.question_usage(user_id)
        if usage.blocked:
            which = (
                f"{usage.day_limit} a day"
                if usage.day_limit is not None and usage.today >= usage.day_limit
                else f"{usage.week_limit} a week"
            )
            raise UpgradeRequiredError(
                f"You've used all your questions ({which}) on the {self.tier(user_id).name} plan. "
                "Upgrade for more, or wait for them to reset.",
                self._next_tier_up(user_id),
            )

    def record_question(self, user_id: str) -> None:
        self.repos.billing.record_question(user_id)

    # --- objects (what the camera tracks) --------------------------------------
    def watchlist(self, user_id: str) -> list[str]:
        return self.repos.billing.watchlist(user_id)

    def add_to_watchlist(self, user_id: str, name: str) -> list[str]:
        current = self.watchlist(user_id)
        if name.lower() in {n.lower() for n in current}:
            return current
        limit = self.tier(user_id).max_objects
        if self.enforced and limit is not None and len(current) >= limit:
            raise UpgradeRequiredError(
                f"The {self.tier(user_id).name} plan watches up to {limit} objects. "
                "Remove one or upgrade to watch more.",
                self._next_tier_up(user_id),
            )
        self.repos.billing.watchlist_add(user_id, name)
        return self.watchlist(user_id)

    def remove_from_watchlist(self, user_id: str, name: str) -> list[str]:
        self.repos.billing.watchlist_remove(user_id, name)
        return self.watchlist(user_id)

    def tracked_names(self, user_id: str) -> set[str] | None:
        """Names the camera may track for this user, or None for no restriction.

        Free: only the hand-picked watchlist (first N if over the limit after a
        downgrade). Home: auto-detected, capped at N distinct objects: the
        objects Recall already knows first, then new ones while there's room.
        A Home user who picked objects by hand gets exactly those."""
        if not self.enforced:
            return None
        tier = self.tier(user_id)
        picked = [n.lower() for n in self.watchlist(user_id)]
        if tier.manual_watchlist:
            return set(picked[: tier.max_objects] if tier.max_objects else picked)
        if tier.max_objects is None:
            return None
        if picked:
            return set(picked[: tier.max_objects])
        return None  # auto: capped in filter_objects

    def filter_objects(self, user_id: str, names: list[str]) -> set[str]:
        """Which detected names to keep (called by Watch mode per analysis)."""
        allowed = self.tracked_names(user_id)
        if allowed is not None:
            return {n for n in names if n.lower() in allowed}
        tier = self.tier(user_id)
        if not self.enforced or tier.max_objects is None:
            return set(names)
        known = [o["name"].lower() for o in sorted(self.repos.objects.list(user_id), key=lambda o: o["created_at"])]
        known = list(dict.fromkeys(known))
        keep = set(known[: tier.max_objects])
        room = tier.max_objects - len(keep)
        out: set[str] = set()
        for n in names:
            if n.lower() in keep:
                out.add(n)
            elif room > 0:
                keep.add(n.lower())
                out.add(n)
                room -= 1
        return out

    # --- cameras ------------------------------------------------------------------
    def check_camera(self, user_id: str, device_id: str, kind: str, known_devices: set[str]) -> None:
        if not self.enforced:
            return
        if kind == "station":
            self.require(user_id, "station")
        elif kind == "stream":
            self.require(user_id, "ip_cameras")
        limit = self.tier(user_id).max_cameras
        if limit is not None and device_id not in known_devices and len(known_devices) >= limit:
            raise UpgradeRequiredError(
                f"The {self.tier(user_id).name} plan allows {limit} camera{'s' if limit != 1 else ''}. "
                "Forget one on the Cameras page or upgrade.",
                self._next_tier_up(user_id),
            )

    # --- history --------------------------------------------------------------------
    def history_days(self, user_id: str) -> int | None:
        return self.tier(user_id).history_days if self.enforced else None

    def billing_users(self) -> set[str]:
        return self.repos.billing.all_user_ids()

    # --- Whop -------------------------------------------------------------------------
    def plans_configured(self) -> dict[tuple[TierId, Period], str]:
        return plan_ids(self.settings)

    async def create_checkout(self, user_id: str, tier: TierId, period: Period) -> str:
        if self.whop is None:
            raise ConfigurationError("Whop is not configured (set WHOP_API_KEY in backend/.env).")
        plan_id = self.plans_configured().get((tier, period))
        if not plan_id:
            raise NotFoundError(f"No Whop plan is configured for {tier} ({period}).")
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
        if not user_id or tier not in self.tiers:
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
        if etype.startswith("payment.") and isinstance(data.get("membership"), dict):
            row = self.apply_membership(data["membership"])
            return f"membership {row['status']}" if row else "ignored"
        return "ignored"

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
        if row is None:
            raise NotFoundError("That membership isn't for a Recall plan.")
        return row

    # --- dev override -------------------------------------------------------------------
    def dev_override_allowed(self) -> bool:
        return not self.settings.is_production and self.settings.billing_dev_override

    def set_dev_tier(self, user_id: str, tier: TierId) -> None:
        mid = f"{DEV_PREFIX}{user_id}"
        if tier == "free":
            self.repos.billing.delete_membership(mid)
            return
        self.repos.billing.upsert_membership(
            {"membership_id": mid, "user_id": user_id, "tier": tier, "status": "active", "updated_at": utc_now_iso()}
        )
