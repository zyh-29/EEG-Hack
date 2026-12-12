"""Membership tiers and what each one unlocks.

Level 1 Free (Basic) · Level 2 Home · Level 3 Pro / Shop. Numeric limits come
from Settings (TIER_* env vars) so they can be tuned without code changes;
0 in the env (None here) means unlimited.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from app.core.config import Settings

TierId = Literal["free", "home", "pro"]
Period = Literal["monthly", "yearly"]

TIER_ORDER: tuple[TierId, ...] = ("free", "home", "pro")

# Feature flags. "built" = works today; the rest are gated placeholders.
FEATURES: dict[str, tuple[str, bool]] = {
    "station": ("Phone as a camera (Station)", True),
    "auto_watch": ("Objects auto-detected (no hand-picking)", True),
    "semantic_search": ("Search by meaning", True),
    "my_items": ('"My items" photo enrollment', True),
    "alerts": ("Alerts when a watched item moves", True),
    "room_3d": ("3D room view you can rotate", False),
    "ip_cameras": ("IP / RTSP cameras", True),
    "export": ("Export your history", True),
    "theft_check": ("Theft check for shops", False),
    "multi_location": ("Multiple rooms and stores", False),
    "ai_answers": ("Real AI answers in full sentences", False),
    "priority": ("Priority processing", False),
    "team_seats": ("Team seats", False),
}

HOME_FEATURES = frozenset({"station", "auto_watch", "semantic_search", "my_items", "alerts", "room_3d"})
PRO_FEATURES = HOME_FEATURES | {"ip_cameras", "export", "theft_check", "multi_location", "ai_answers", "priority", "team_seats"}


@dataclass(frozen=True)
class Tier:
    id: TierId
    level: int
    name: str
    tagline: str
    max_cameras: int | None
    max_objects: int | None
    questions_per_day: int | None
    questions_per_week: int | None
    history_days: int | None
    features: frozenset[str]
    price_monthly: str | None
    price_yearly: str | None
    highlights: tuple[str, ...]

    def has(self, feature: str) -> bool:
        return feature in self.features

    @property
    def manual_watchlist(self) -> bool:
        return not self.has("auto_watch")


def _limit(value: int) -> int | None:
    return None if value <= 0 else value


def _count(n: int | None, one: str, many: str) -> str:
    return f"Unlimited {many}" if n is None else f"{n} {one if n == 1 else many}"


def build_tiers(s: Settings) -> dict[TierId, Tier]:
    def history(days: int | None) -> str:
        if days is None:
            return "Unlimited history"
        return "1 week of history" if days == 7 else f"{days} days of history"

    def questions(day: int | None, week: int | None) -> str:
        if day is None and week is None:
            return "Unlimited questions"
        return f"{day or 'Unlimited'} questions a day, {week or 'unlimited'} a week"

    free_cam, home_cam = _limit(s.tier_free_max_cameras), _limit(s.tier_home_max_cameras)
    free_obj, home_obj = _limit(s.tier_free_max_objects), _limit(s.tier_home_max_objects)
    tiers: dict[TierId, Tier] = {
        "free": Tier(
            id="free", level=1, name="Free", tagline="Basic",
            max_cameras=free_cam, max_objects=free_obj,
            questions_per_day=_limit(s.tier_free_questions_per_day),
            questions_per_week=_limit(s.tier_free_questions_per_week),
            history_days=_limit(s.tier_free_history_days),
            features=frozenset(), price_monthly="$0", price_yearly=None,
            highlights=(),
        ),
        "home": Tier(
            id="home", level=2, name="Home", tagline="For your home",
            max_cameras=home_cam, max_objects=home_obj,
            questions_per_day=_limit(s.tier_home_questions_per_day),
            questions_per_week=_limit(s.tier_home_questions_per_week),
            history_days=_limit(s.tier_home_history_days),
            features=HOME_FEATURES,
            price_monthly=s.tier_home_price_monthly or None,
            price_yearly=s.tier_home_price_yearly or None,
            highlights=(),
        ),
        "pro": Tier(
            id="pro", level=3, name="Pro", tagline="Pro / Shop",
            max_cameras=_limit(s.tier_pro_max_cameras), max_objects=_limit(s.tier_pro_max_objects),
            questions_per_day=_limit(s.tier_pro_questions_per_day),
            questions_per_week=_limit(s.tier_pro_questions_per_week),
            history_days=_limit(s.tier_pro_history_days),
            features=PRO_FEATURES,
            price_monthly=s.tier_pro_price_monthly or None,
            price_yearly=s.tier_pro_price_yearly or None,
            highlights=(),
        ),
    }
    # Human-readable plan cards, built from the actual limits.
    out: dict[TierId, Tier] = {}
    for tid, t in tiers.items():
        lines = [
            _count(t.max_cameras, "camera", "cameras")
            + (", still only" if tid == "free" else ", plus phone-as-camera" if tid == "home" else ", including IP/RTSP"),
            (
                f"Watch up to {t.max_objects} objects, "
                + ("picked by hand" if t.manual_watchlist else "auto-detected")
                if t.max_objects
                else "Unlimited objects"
            ),
            questions(t.questions_per_day, t.questions_per_week),
            history(t.history_days) + (", plus export" if t.has("export") else ""),
            "Search by meaning" if t.has("semantic_search") else "Search by name only",
        ]
        order = [f for f in FEATURES if f not in {"station", "auto_watch", "semantic_search", "ip_cameras", "export"}]
        lines += [FEATURES[f][0] + ("" if FEATURES[f][1] else " (coming soon)") for f in order if t.has(f)]
        lines.append("People blurred in photos")
        out[tid] = Tier(**{**t.__dict__, "highlights": tuple(lines)})
    return out


def plan_ids(s: Settings) -> dict[tuple[TierId, Period], str]:
    """(tier, period) -> Whop plan id, only for the plans that are configured."""
    raw = {
        ("home", "monthly"): s.whop_plan_home_monthly,
        ("home", "yearly"): s.whop_plan_home_yearly,
        ("pro", "monthly"): s.whop_plan_pro_monthly,
        ("pro", "yearly"): s.whop_plan_pro_yearly,
    }
    return {k: v.strip() for k, v in raw.items() if v.strip()}


def tier_for_plan(s: Settings, plan_id: str | None) -> TierId | None:
    if not plan_id:
        return None
    for (tier, _), pid in plan_ids(s).items():
        if pid == plan_id:
            return tier
    return None


def cheapest_tier_with(tiers: dict[TierId, Tier], feature: str) -> TierId | None:
    for tid in TIER_ORDER:
        if tiers[tid].has(feature):
            return tid
    return None
