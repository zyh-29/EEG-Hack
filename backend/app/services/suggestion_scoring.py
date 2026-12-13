"""Pure functions behind Suggestions: product matching and scoring.

- Product matching: offers from different stores that are the same product
  become one candidate (GTIN first, then brand + title similarity).
- Trend: Best Sellers Rank is relative within its list, so it is normalised per
  (store, list). Rank velocity (the climb since the last run) counts more than a
  single snapshot, and showing up at several stores adds to it.
- Fit: complements of what's on the shelf score high; substitutes would take
  sales from stocked items (cannibalization), so they are penalised.
- Margin: retail vs supplier price when both were found.
- Demand: an explainable attribute score (how much of this shop is that category,
  and how well buyers rate the product).
"""

from __future__ import annotations

import random
import re
from dataclasses import dataclass, field

from app.schemas.suggestions import Evidence, Offer, Relation, ShopProfile, Suggestion
from app.services.suggestion_llm import _singular, category_of, shop_category_for, tokens

SIMILAR = 0.6  # title token Jaccard at or above which two offers are one product
STOCKED = 0.8  # ... at or above which a candidate is already on the shelf
FIT = {"complement": 1.0, "unrelated": 0.15, "substitute": 0.0}
PER_CATEGORY = 3  # suggestions from one category before others get a turn
MOVERS_BONUS = 0.15  # trend boost for a product on a last-24-hours movers list
LIST_LABEL = {"best_sellers": "Best Sellers", "movers": "Movers & Shakers", "new_releases": "Hot New Releases", "trending": "Trending"}
STORE_LABEL = {"amazon.com": "Amazon", "target.com": "Target", "walmart.com": "Walmart", "bestbuy.com": "Best Buy"}


def rank_source(offer: Offer) -> str:
    """Rank history key: ranks only compare within one store's one list."""
    return offer.source if offer.list_kind == "best_sellers" else f"{offer.source}#{offer.list_kind}"


def list_name(source: str, kind: str) -> str:
    return f"{STORE_LABEL.get(source, source)} {LIST_LABEL.get(kind, kind)}"


def _gtin(value: str | None) -> str | None:
    digits = re.sub(r"\D", "", value or "")
    if len(digits) < 8:
        return None
    return digits.lstrip("0") or None


def _title_tokens(offer: Offer) -> set[str]:
    brand = set(tokens(offer.brand or ""))
    return {_singular(t) for t in tokens(offer.name)} - brand


def jaccard(a: set[str], b: set[str]) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


@dataclass
class Candidate:
    key: str
    offers: list[Offer] = field(default_factory=list)

    @property
    def best(self) -> Offer:
        """The offer whose name and brand represent the product (a retailer's, if any)."""
        return max(self.offers, key=lambda o: (o.brand is not None, o.price is not None, -len(o.name)))

    @property
    def stores(self) -> set[str]:
        return {o.source for o in self.offers}


def product_key(offer: Offer) -> str:
    gtin = _gtin(offer.gtin)
    if gtin:
        return f"gtin:{gtin}"
    brand = "-".join(tokens(offer.brand or "")) or "nobrand"
    return f"{brand}:{'-'.join(sorted(_title_tokens(offer))[:8])}"


def match_offers(offers: list[Offer]) -> list[Candidate]:
    candidates: list[Candidate] = []
    by_gtin: dict[str, Candidate] = {}
    for offer in offers:
        gtin = _gtin(offer.gtin)
        if gtin and gtin in by_gtin:
            by_gtin[gtin].offers.append(offer)
            continue
        toks = _title_tokens(offer)
        brand = (offer.brand or "").strip().lower()
        match = None
        for cand in candidates:
            other = cand.best
            other_brand = (other.brand or "").strip().lower()
            if brand and other_brand and brand != other_brand:
                continue
            if any(jaccard(toks, _title_tokens(o)) >= SIMILAR for o in cand.offers):
                match = cand
                break
        if match is None:
            match = Candidate(key=product_key(offer))
            candidates.append(match)
        match.offers.append(offer)
        if gtin:
            by_gtin[gtin] = match
    return candidates


def rank_scores(offers: list[Offer]) -> dict[int, float]:
    """id(offer) -> 0..1, 1 = top of its (store, list). Ranks only compare within a list."""
    lists: dict[tuple[str, str], int] = {}
    for o in offers:
        if o.best_sellers_rank:
            k = (rank_source(o), (o.rank_category or "").lower())
            lists[k] = max(lists.get(k, 0), o.best_sellers_rank)
    out: dict[int, float] = {}
    for o in offers:
        if o.best_sellers_rank:
            worst = max(lists[(rank_source(o), (o.rank_category or "").lower())], 10)
            out[id(o)] = round(1 - (o.best_sellers_rank - 1) / worst, 4)
    return out


def is_stocked(name: str, profile: ShopProfile) -> bool:
    cand = {_singular(t) for t in tokens(name)}
    return any(jaccard(cand, {_singular(t) for t in tokens(s)}) >= STOCKED for s in profile.stocked)


def score_candidates(
    candidates: list[Candidate],
    profile: ShopProfile,
    relations: dict[str, tuple[Relation, list[str], str]],
    previous_ranks: dict[tuple[str, str], int],
    weights: dict[str, float],
    suppliers: set[str],
    limit: int = 8,
    window: str = "week",
) -> list[Suggestion]:
    """Ranked suggestions. `previous_ranks`: (offer product key, rank_source) -> the
    earliest rank seen within the trend window."""
    all_offers = [o for c in candidates for o in c.offers]
    ranks = rank_scores(all_offers)
    shares = {c.name.lower(): c.share for c in profile.categories}
    top_share = max(shares.values(), default=0) or 1
    total_w = sum(weights.values()) or 1
    out: list[Suggestion] = []
    for cand in candidates:
        best = cand.best
        if is_stocked(best.name, profile):
            continue
        relation, pairs, reason = relations.get(best.name, ("unrelated", [], ""))
        retail = [o for o in cand.offers if o.source not in suppliers]
        if not retail:
            continue  # only on a supplier site: not evidence that shoppers want it

        # Trend
        evidence: list[Evidence] = []
        rank_vals, climbs = [], []
        for o in retail:
            change = None
            prev = previous_ranks.get((product_key(o), rank_source(o)))
            if prev and o.best_sellers_rank:
                change = prev - o.best_sellers_rank
                climbs.append(max(-1.0, min(1.0, change / max(prev, 1))))
            if id(o) in ranks:
                rank_vals.append(ranks[id(o)])
            evidence.append(
                Evidence(
                    source=o.source, url=o.url, rank=o.best_sellers_rank, rank_category=o.rank_category,
                    rank_change=change, list_kind=o.list_kind, price=o.price, fetched_at=o.fetched_at,
                )
            )
        stores = len({o.source for o in retail})
        trend = (sum(rank_vals) / len(rank_vals)) if rank_vals else 0.3
        if climbs:
            trend += 0.5 * (sum(climbs) / len(climbs))
        trend += min(0.3, 0.15 * (stores - 1))
        if any(o.list_kind == "movers" for o in retail):
            trend += MOVERS_BONUS  # climbing fast in the last 24 hours
        trend = max(0.0, min(1.0, trend))

        # Fit
        fit = FIT[relation]

        # Margin
        retail_prices = [o.price for o in retail if o.price]
        supplier_prices = [o.price for o in cand.offers if o.source in suppliers and o.price]
        margin = None
        if retail_prices and supplier_prices:
            low = min(retail_prices)
            margin = round(max(0.0, min(1.0, (low - min(supplier_prices)) / low)), 3)
        margin_score = margin if margin is not None else 0.5

        # Demand (attributes)
        cat = (best.category or category_of(best.name) or "").lower()
        shop_cat = shop_category_for(category_of(best.name), list(shares)) or (cat if cat in shares else None)
        share = shares.get(shop_cat, 0.0) / top_share if shop_cat else 0.0
        ratings = [o.rating for o in retail if o.rating]
        rating = (sum(ratings) / len(ratings) / 5) if ratings else 0.5
        fast = 0.2 if relation == "complement" and set(pairs) & set(profile.fast_movers) else 0.0
        demand = round(min(1.0, 0.6 * share + 0.4 * rating + fast), 4)

        parts = {"trend": round(trend, 3), "fit": fit, "margin": round(margin_score, 3), "demand": round(demand, 3)}
        score = sum(weights.get(k, 0) * v for k, v in parts.items()) / total_w
        if relation == "substitute":
            score *= 0.5  # cannibalization: it mostly moves sales off a stocked item

        top = min((o for o in retail if o.best_sellers_rank), key=lambda o: o.best_sellers_rank or 0, default=None)
        trend_bits = []
        if top:
            trend_bits.append(
                f"#{top.best_sellers_rank} on {list_name(top.source, top.list_kind)}"
                + (f" in {top.rank_category}" if top.rank_category else "")
            )
        moved = [e for e in evidence if e.rank_change]
        if moved:
            trend_bits.append(
                f"{'up' if moved[0].rank_change > 0 else 'down'} {abs(moved[0].rank_change)} places this {window}"
            )
        if stores > 1:
            trend_bits.append(f"selling at {stores} stores")
        out.append(
            Suggestion(
                key=cand.key,
                name=best.name,
                brand=best.brand,
                category=shop_cat or cat or None,
                price=min(retail_prices) if retail_prices else None,
                currency=next((o.currency for o in retail if o.currency), None),
                margin=margin,
                relation=relation,
                pairs_with=pairs,
                score=round(score, 4),
                scores=parts,
                stores=stores,
                trend_reason="; ".join(trend_bits) or f"Listed on {list_name(retail[0].source, retail[0].list_kind)}",
                climbing=any((e.rank_change or 0) > 0 for e in evidence),
                fit_reason=reason,
                evidence=evidence,
            )
        )
    out.sort(key=lambda s: -s.score)
    # Keep the list varied: at most PER_CATEGORY from one category, unless nothing else is left.
    picked: list[Suggestion] = []
    counts: dict[str, int] = {}
    for sug in out:
        key = sug.category or ""
        if counts.get(key, 0) < PER_CATEGORY:
            picked.append(sug)
            counts[key] = counts.get(key, 0) + 1
    rest = [sug for sug in out if sug not in picked]
    return (picked + rest)[:limit]


def pick_varied(suggestions: list[Suggestion], k: int, rng: random.Random) -> list[Suggestion]:
    """A random pick of k, weighted toward higher scores, so runs vary.

    Unrelated products only fill in when there aren't enough related ones, and
    no category gets more than PER_CATEGORY unless nothing else is left. The
    pick is shown best first."""
    related = [s for s in suggestions if s.relation != "unrelated"]
    pool = related if len(related) >= k else list(suggestions)
    picked: list[Suggestion] = []
    counts: dict[str, int] = {}
    for capped in (True, False):
        while len(picked) < k:
            options = [
                s for s in pool
                if s not in picked and (not capped or counts.get(s.category or "", 0) < PER_CATEGORY)
            ]  # fmt: skip
            if not options:
                break
            choice = rng.choices(options, weights=[max(s.score, 0.01) ** 2 for s in options])[0]
            picked.append(choice)
            counts[choice.category or ""] = counts.get(choice.category or "", 0) + 1
    return sorted(picked, key=lambda s: -s.score)
