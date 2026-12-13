"""Restock: which household consumables are running out, and the cart that refills them.

Two sources feed the same cart:

- **Cameras (real app).** A pack's "lifetime" is the time from when it first
  appears until it disappears (no sighting for RESTOCK_GONE_HOURS). Recall averages
  the finished lifetimes per item, predicts when the current pack runs out, and
  flags the item when RESTOCK_LEAD_DAYS (2) or fewer are left. Before any pack
  has been used up, a typical lifetime stands in.
- **Manual.** "Running low" on an item puts it in the cart whatever the estimate says.
- **Home simulator.** The sim sends each consumable's level (0-1); 25% or less is low.

Prices are placeholders until real ones are decided (one place: CONSUMABLES).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal

Status = Literal["ok", "low", "out", "unknown"]
LOW_LEVEL = 0.25


@dataclass(frozen=True)
class Consumable:
    id: str
    name: str
    unit: str
    price_cents: int  # PLACEHOLDER price
    typical_days: float  # lifetime of one pack before any is seen used up
    synonyms: tuple[str, ...] = ()

    @property
    def sku(self) -> str:
        return f"recall_restock_{self.id}"


# The eight things a household runs through fastest.
CONSUMABLES: tuple[Consumable, ...] = (
    Consumable("milk", "Milk", "1 gallon", 429, 5, ("milk", "milk carton", "milk jug")),
    Consumable("eggs", "Eggs", "dozen", 399, 7, ("eggs", "egg carton")),
    Consumable("coffee", "Coffee", "12 oz bag", 999, 10, ("coffee", "coffee bag", "coffee pods")),
    Consumable("toilet_paper", "Toilet paper", "12 rolls", 1199, 14, ("toilet paper", "toilet roll")),
    Consumable("paper_towels", "Paper towels", "6 rolls", 1099, 14, ("paper towels", "paper towel", "kitchen roll")),
    Consumable("dish_soap", "Dish soap", "20 oz", 349, 21, ("dish soap", "dishwashing liquid")),
    Consumable("trash_bags", "Trash bags", "40 count", 1299, 30, ("trash bags", "garbage bags", "bin bags")),
    Consumable("detergent", "Laundry detergent", "92 oz", 1399, 30, ("laundry detergent", "detergent")),
)
BY_ID = {c.id: c for c in CONSUMABLES}


def packs(sightings: list[datetime], gone: timedelta) -> list[tuple[datetime, datetime]]:
    """Split sightings into packs: a gap longer than `gone` means the pack ran out."""
    runs: list[tuple[datetime, datetime]] = []
    for t in sorted(sightings):
        if runs and t - runs[-1][1] <= gone:
            runs[-1] = (runs[-1][0], t)
        else:
            runs.append((t, t))
    return runs


def estimate(
    item: Consumable,
    sightings: list[datetime],
    now: datetime,
    *,
    lead_days: float,
    gone_hours: float,
) -> dict[str, Any]:
    gone = timedelta(hours=gone_hours)
    runs = packs(sightings, gone)
    if not runs:
        return {"status": "unknown", "days_left": None, "lifetime_days": item.typical_days, "packs_used": 0}
    present = now - runs[-1][1] <= gone
    finished = runs if not present else runs[:-1]
    used = [(end - start).total_seconds() / 86400 for start, end in finished]
    used = [d for d in used if d > 0]
    lifetime = sum(used) / len(used) if used else item.typical_days
    if not present:
        return {"status": "out", "days_left": 0.0, "lifetime_days": round(lifetime, 2), "packs_used": len(finished)}
    age = (now - runs[-1][0]).total_seconds() / 86400
    left = max(0.0, lifetime - age)
    return {
        "status": "low" if left <= lead_days else "ok",
        "days_left": round(left, 2),
        "lifetime_days": round(lifetime, 2),
        "packs_used": len(finished),
    }


def status_for_level(level: float) -> Status:
    if level <= 0:
        return "out"
    return "low" if level <= LOW_LEVEL else "ok"


def line_items(cart: list[tuple[Consumable, int]]) -> list[dict[str, Any]]:
    """Bilt Checkout line items (our own catalog; prices in cents, USD only)."""
    out = []
    for item, qty in cart:
        out.append({
            "integratorSkuId": item.sku,
            "title": f"{item.name} ({item.unit})",
            "lineItemType": "PRODUCT",
            "quantity": qty,
            "unitPriceCents": item.price_cents,
            "amountCents": item.price_cents * qty,
            "currency": "USD",
        })
    return out
