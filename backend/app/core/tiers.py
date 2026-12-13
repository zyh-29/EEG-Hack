"""Membership plans and what each one unlocks.

Every account starts with a free trial at the Business level (TRIAL_DAYS, 3 by
default, no card). After that it drops to the Free plan (unless
FREE_TIER_ENABLED=false, in which case the app locks) until the user buys one of
two monthly plans on Whop:

  Free      $0          cameras (phones, webcams, IP), keyword search, history
  Home      $9.99/mo    unlimited, every feature except theft detection and guide-me
  Business  $49.99/mo   everything in Home, plus theft detection, guide-me and suggestions (shops)
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from app.core.config import Settings

TierId = Literal["free", "trial", "home", "pro"]
PaidTier = Literal["home", "pro"]

TIER_ORDER: tuple[TierId, ...] = ("free", "trial", "home", "pro")  # a paid plan wins
PAID_TIERS: tuple[PaidTier, ...] = ("home", "pro")

# feature -> (label, built). Unbuilt features are gated placeholders.
FEATURES: dict[str, tuple[str, bool]] = {
    "station": ("Phone as a camera (Station)", True),
    "ip_cameras": ("IP / RTSP cameras", True),
    "semantic_search": ("Search by meaning", True),
    "my_items": ('"My items" photo enrollment', True),
    "alerts": ("Alerts when an item moves", True),
    "room_3d": ("3D room view you can rotate", True),
    "export": ("Export your history", True),
    "multi_location": ("Multiple rooms and stores", True),
    "theft_check": ("Theft detection for shops", False),
    "guide_me": ("Guide-me: a path to the item you searched, live on camera and in the 3D room", False),
    "suggestions": ("Suggestions: trending products that fit your shop", True),
}

PRO_ONLY = frozenset({"theft_check", "guide_me", "suggestions"})
HOME_FEATURES = frozenset(FEATURES) - PRO_ONLY
PRO_FEATURES = frozenset(FEATURES)
# The Free plan keeps the core loop (cameras in, ask where things are, see the
# history) and leaves out search by meaning, My items, alerts, the 3D room,
# export, multiple rooms and every Business feature.
FREE_FEATURES = frozenset({"station", "ip_cameras"})


@dataclass(frozen=True)
class Tier:
    id: TierId
    level: int
    name: str
    tagline: str
    price_monthly: str | None
    features: frozenset[str]
    highlights: tuple[str, ...]

    def has(self, feature: str) -> bool:
        return feature in self.features


def _label(feature: str) -> str:
    label, built = FEATURES[feature]
    return label if built else f"{label} (coming soon)"


def build_tiers(s: Settings) -> dict[TierId, Tier]:
    common = (
        "Unlimited cameras: phones, webcams and IP/RTSP",
        "Unlimited objects and questions",
        *(_label(f) for f in FEATURES if f not in PRO_ONLY and f not in {"station", "ip_cameras"}),
        "People blurred in photos",
    )
    days = s.trial_days
    trial_len = f"{days:g} day{'s' if days != 1 else ''}"
    return {
        "free": Tier(
            id="free", level=0, name="Free", tagline="Free forever, no card",
            price_monthly="$0", features=FREE_FEATURES,
            highlights=(
                "Cameras: phones, webcams and IP/RTSP",
                "Ask where things are (keyword search)",
                "Your full history of where things were seen",
                "People blurred in photos",
            ),
        ),
        "trial": Tier(
            id="trial", level=0, name="Free trial", tagline=f"{trial_len}, no card needed",
            price_monthly="$0", features=PRO_FEATURES,
            highlights=(f"Everything in Business for {trial_len}", "Then pick Home or Business, or keep Free"),
        ),
        "home": Tier(
            id="home", level=1, name="Home", tagline="For your home",
            price_monthly=s.tier_home_price_monthly or None, features=HOME_FEATURES,
            highlights=common,
        ),
        "pro": Tier(
            id="pro", level=2, name="Business", tagline="For stores and warehouses",
            price_monthly=s.tier_pro_price_monthly or None, features=PRO_FEATURES,
            highlights=("Everything in Home", *(_label(f) for f in FEATURES if f in PRO_ONLY)),
        ),
    }


def plan_ids(s: Settings) -> dict[PaidTier, str]:
    """Paid tier -> Whop plan id, only for the plans that are configured."""
    raw = {"home": s.whop_plan_home_monthly, "pro": s.whop_plan_pro_monthly}
    return {k: v.strip() for k, v in raw.items() if v.strip()}  # type: ignore[misc]


def tier_for_plan(s: Settings, plan_id: str | None) -> PaidTier | None:
    if not plan_id:
        return None
    for tier, pid in plan_ids(s).items():
        if pid == plan_id:
            return tier
    return None
