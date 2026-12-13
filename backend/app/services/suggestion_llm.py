"""The judgement calls behind Suggestions: what kind of shop this is, and whether
a trending product is a complement or a substitute of what it already sells.

MockSuggestionLLM is rule-based (tests and no key). AnthropicSuggestionLLM asks
Claude and falls back to the mock if the call fails, so a run never dies on it.
"""

from __future__ import annotations

import json
import logging
import re
from abc import ABC, abstractmethod
from typing import Any

import httpx

from app.core.config import Settings
from app.schemas.suggestions import CategoryShare, Relation, ShopProfile

logger = logging.getLogger(__name__)

# category -> words that put a label or product in it
TAXONOMY: dict[str, tuple[str, ...]] = {
    "phone accessories": ("phone", "case", "charger", "cable", "usb", "magsafe", "screen protector", "power bank", "earbuds", "airpods", "headphones", "adapter", "lightning", "stand", "mount", "popsocket"),
    "electronics": ("laptop", "keyboard", "mouse", "monitor", "speaker", "camera", "tablet", "remote", "console", "controller", "tv", "router", "battery", "smartwatch", "watch"),
    "kitchen": ("cup", "mug", "bowl", "plate", "fork", "knife", "spoon", "pan", "pot", "kettle", "bottle", "jar", "cutting board", "blender", "toaster", "glass"),
    "stationery": ("pen", "pencil", "notebook", "book", "paper", "marker", "scissors", "tape", "stapler", "folder", "eraser", "envelope", "sticky notes"),
    "grocery": ("snack", "chips", "soda", "water", "juice", "coffee", "tea", "candy", "chocolate", "cereal", "banana", "apple", "orange", "bread", "milk", "can"),
    "beauty": ("lipstick", "makeup", "perfume", "lotion", "shampoo", "soap", "brush", "comb", "nail", "skincare", "toothbrush", "toothpaste", "razor"),
    "clothing": ("shirt", "t-shirt", "sweatshirt", "sweater", "jean", "legging", "hoodie", "jacket", "hat", "cap", "sock", "shoe", "sneaker", "bag", "backpack", "wallet", "belt", "scarf", "glove", "sunglasses", "glasses"),
    "toys": ("toy", "teddy bear", "lego", "doll", "puzzle", "game", "ball", "plush", "figure", "kite"),
    "tools": ("hammer", "screwdriver", "wrench", "drill", "pliers", "tape measure", "flashlight", "glue", "nail gun", "saw"),
    "home decor": ("vase", "plant", "potted plant", "candle", "frame", "clock", "lamp", "pillow", "blanket", "rug", "mirror"),
    "sports": ("tennis racket", "baseball", "bat", "frisbee", "skateboard", "yoga", "dumbbell", "helmet", "racket", "bicycle"),
}

# Detector classes that say little about a shop on their own.
COARSE = {"bottle", "box", "bag", "cup", "can", "book", "package", "container", "object", "item", "jar"}

STOP = {"the", "a", "an", "for", "with", "and", "of", "in", "to", "new", "pack", "set", "inch", "in.", "oz", "ml", "&"}


def tokens(text: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9]+", text.lower()) if t not in STOP]


def _singular(word: str) -> str:
    return word[:-1] if len(word) > 3 and word.endswith("s") and not word.endswith("ss") else word


def category_of(text: str) -> str | None:
    """The taxonomy category whose words appear in `text`. The name itself counts
    before the marketing tail ("Sweatshirt | Water Repellent" is not a drink)."""
    head = re.split(r"[|(\[]", text, maxsplit=1)[0]
    return _category_in(head) or (_category_in(text) if head != text else None)


def _category_in(text: str) -> str | None:
    lowered = " " + " ".join(_singular(t) for t in re.findall(r"[a-z0-9-]+", text.lower())) + " "
    # A word at the end names the thing ("coffee mug" is a mug), so it wins first.
    best: tuple[int, int, str] | None = None
    for cat, words in TAXONOMY.items():
        for w in words:
            if f" {w} " in lowered:
                rank = (int(lowered.endswith(f" {w} ")), len(w), cat)
                if best is None or rank[:2] > best[:2]:
                    best = rank
    return best[2] if best else None


# Store department names that mean a taxonomy category.
ALIASES: dict[str, tuple[str, ...]] = {
    "phone accessories": ("phone", "mobile", "cell", "electronics"),
    "electronics": ("electronic", "tech", "computer"),
    "kitchen": ("kitchen", "home", "housewares"),
    "home decor": ("home", "decor", "furniture"),
    "clothing": ("apparel", "fashion", "clothes", "shoes"),
    "grocery": ("grocery", "food", "snack", "drink", "beverage", "pantry"),
    "beauty": ("beauty", "pharmacy", "health", "personal care", "cosmetic"),
    "toys": ("toy", "game", "kids"),
    "sports": ("sport", "outdoor", "fitness"),
    "stationery": ("office", "school", "stationery", "book"),
    "tools": ("hardware", "tool", "diy"),
}


def shop_category_for(cat: str | None, shop_categories: list[str]) -> str | None:
    """The shop's own category (e.g. a department "Apparel") that a taxonomy
    category (e.g. "clothing") belongs to."""
    if not cat:
        return None
    lowered = {c.lower(): c for c in shop_categories}
    if cat in lowered:
        return lowered[cat]
    for name_l, name in lowered.items():
        if any(alias in name_l for alias in ALIASES.get(cat, ())):
            return name
    return None


class SuggestionLLM(ABC):
    name = "base"

    @abstractmethod
    async def profile(self, labels: dict[str, int], groups: dict[str, str] | None = None) -> ShopProfile:
        """`labels`: product on the shelves -> how much of the shelf it takes.
        `groups`: product -> its department, when the store already knows it."""

    @abstractmethod
    async def relate(self, profile: ShopProfile, candidates: list[str]) -> dict[str, tuple[Relation, list[str], str]]:
        """candidate -> (relation, stocked items it pairs with, one-line reason)."""

    async def extract_offers(self, page_text: str, url: str) -> list[dict[str, Any]]:
        """Products from a page's text when String's schema extraction came back empty."""
        return []


class MockSuggestionLLM(SuggestionLLM):
    name = "mock"

    async def profile(self, labels: dict[str, int], groups: dict[str, str] | None = None) -> ShopProfile:
        clean = {k.strip(): max(1, v) for k, v in labels.items() if k.strip()}
        known_groups = {k.strip(): v.strip().lower() for k, v in (groups or {}).items() if v and v.strip()}
        total = sum(clean.values()) or 1
        groups: dict[str, list[str]] = {}
        weights: dict[str, int] = {}
        for label, count in clean.items():
            cat = known_groups.get(label) or category_of(label) or label.lower()
            groups.setdefault(cat, []).append(label)
            weights[cat] = weights.get(cat, 0) + count
        cats = sorted(weights, key=lambda c: -weights[c])
        categories = [CategoryShare(name=c, share=round(weights[c] / total, 3), items=groups[c]) for c in cats[:6]]
        coarse = [label for label in clean if label.lower() in COARSE]
        known = sum(weights[c] for c in cats if c in TAXONOMY or c in known_groups.values())
        if not clean:
            store_type = "shop (nothing seen on the shelves yet)"
            confidence = 0.0
        else:
            top = weights[cats[0]] / total
            if len(cats) >= 4 and top < 0.5:
                store_type = "general store"
            else:
                store_type = f"{cats[0]} shop" if cats[0] in TAXONOMY or known_groups else f"shop selling {cats[0]}"
            confidence = round(min(0.9, 0.3 + 0.6 * known / total) * (0.7 if coarse else 1.0), 2)
        summary = (
            f"Looks like a {store_type}." if clean else "Point a camera at your shelves so Recall can see what you sell."
        )
        return ShopProfile(
            store_type=store_type,
            categories=categories,
            stocked=list(clean),
            coarse_labels=coarse,
            confidence=confidence,
            summary=summary,
        )

    async def relate(self, profile: ShopProfile, candidates: list[str]) -> dict[str, tuple[Relation, list[str], str]]:
        shop_cats = {c.name: c.items for c in profile.categories}
        stocked_tokens = {s: {_singular(t) for t in tokens(s)} for s in profile.stocked}
        out: dict[str, tuple[Relation, list[str], str]] = {}
        for name in candidates:
            cand = {_singular(t) for t in tokens(name)}
            # Same kind of thing as something on the shelf: a substitute.
            same = [s for s, toks in stocked_tokens.items() if toks and cand & toks and _head(name) in toks]
            cat = shop_category_for(category_of(name), list(shop_cats))
            if same:
                out[name] = ("substitute", same, f"Another {_head(name)}, like the {same[0]} you already sell.")
            elif cat:
                fast = [p for p in shop_cats[cat] if p in profile.fast_movers]
                pairs = (fast + [p for p in shop_cats[cat] if p not in fast])[:3]
                out[name] = ("complement", pairs, f"Fits your {cat} range and goes with your {', '.join(pairs)}.")
            else:
                out[name] = ("unrelated", [], "Doesn't match what's on your shelves.")
        return out


def _head(name: str) -> str:
    """The noun a product name is about: its last meaningful word ('USB-C charging cable' -> 'cable')."""
    toks = [_singular(t) for t in tokens(name) if not t.isdigit()]
    return toks[-1] if toks else ""


class AnthropicSuggestionLLM(SuggestionLLM):
    name = "anthropic"
    URL = "https://api.anthropic.com/v1/messages"

    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.settings = settings
        self.fallback = MockSuggestionLLM()
        self._transport = transport

    async def _ask(self, system: str, prompt: str, max_tokens: int = 2000) -> Any:
        async with httpx.AsyncClient(timeout=90, transport=self._transport) as http:
            res = await http.post(
                self.URL,
                headers={
                    "x-api-key": self.settings.anthropic_api_key.strip(),
                    "anthropic-version": "2023-06-01",
                    "content-type": "application/json",
                },
                json={
                    "model": self.settings.anthropic_model,
                    "max_tokens": max_tokens,
                    "system": system + " Reply with JSON only, no prose.",
                    "messages": [{"role": "user", "content": prompt}],
                },
            )
        res.raise_for_status()
        text = "".join(b.get("text", "") for b in res.json().get("content", []) if b.get("type") == "text")
        return _json_in(text)

    async def profile(self, labels: dict[str, int], groups: dict[str, str] | None = None) -> ShopProfile:
        base = await self.fallback.profile(labels, groups)
        if not labels:
            return base
        groups = groups or {}
        try:
            data = await self._ask(
                "You are a retail category manager. From the products a camera sees on a shop's shelves, "
                "describe the shop.",
                "Products on the shelves (label: share of shelf, larger = more space):\n"
                + "\n".join(f"- {k}: {v}" + (f" (department: {groups[k]})" if groups.get(k) else "") for k, v in labels.items())
                + '\n\nReturn {"store_type": str, "summary": str (one sentence), "price_band": str|null, '
                '"categories": [{"name": str, "share": number 0-1, "items": [labels]}], '
                '"coarse_labels": [labels too generic to tell what is sold], "confidence": number 0-1}.',
            )
            cats = [CategoryShare(**c) for c in data.get("categories", []) if c.get("name")]
            return ShopProfile(
                store_type=str(data.get("store_type") or base.store_type),
                summary=str(data.get("summary") or base.summary),
                price_band=data.get("price_band"),
                categories=cats or base.categories,
                stocked=base.stocked,
                coarse_labels=[str(x) for x in data.get("coarse_labels", [])],
                confidence=float(data.get("confidence", base.confidence)),
            )
        except Exception as exc:  # noqa: BLE001 - any failure falls back to the rules
            logger.warning("Anthropic profile failed, using rules: %s", exc)
            return base

    async def relate(self, profile: ShopProfile, candidates: list[str]) -> dict[str, tuple[Relation, list[str], str]]:
        base = await self.fallback.relate(profile, candidates)
        if not candidates:
            return base
        try:
            data = await self._ask(
                "You are a retail category manager deciding what a shop should add to its range. A complement is "
                "bought alongside what the shop sells; a substitute is bought instead of it (it would take its sales).",
                f"Shop: {profile.store_type}. Stocked: {', '.join(profile.stocked)}.\n"
                "Candidates:\n" + "\n".join(f"- {c}" for c in candidates)
                + '\n\nReturn {"items": [{"name": candidate exactly, "relation": "complement"|"substitute"|"unrelated", '
                '"pairs_with": [stocked items], "reason": one short sentence for the shop owner}]}.',
                max_tokens=4000,
            )
            out = dict(base)
            for item in data.get("items", []):
                name, rel = item.get("name"), item.get("relation")
                if name in out and rel in ("complement", "substitute", "unrelated"):
                    pairs = [p for p in item.get("pairs_with", []) if isinstance(p, str)]
                    out[name] = (rel, pairs, str(item.get("reason") or ""))
            return out
        except Exception as exc:  # noqa: BLE001
            logger.warning("Anthropic relate failed, using rules: %s", exc)
            return base

    async def extract_offers(self, page_text: str, url: str) -> list[dict[str, Any]]:
        try:
            data = await self._ask(
                "Extract the product list from a store's bestseller page text. Only include products that are "
                "actually on the page; never invent values.",
                f"Page: {url}\n\n{page_text[:40_000]}\n\n"
                'Return {"products": [{"name": str, "brand": str|null, "price": number|null, "currency": str|null, '
                '"rank": int|null, "rankCategory": str|null, "rating": number|null, "reviewCount": int|null, '
                '"url": str|null}]}.',
                max_tokens=4000,
            )
            return [p for p in data.get("products", []) if isinstance(p, dict) and p.get("name")]
        except Exception as exc:  # noqa: BLE001
            logger.warning("Anthropic extraction failed: %s", exc)
            return []


def _json_in(text: str) -> Any:
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end < start:
        raise ValueError("no JSON in reply")
    return json.loads(text[start : end + 1])


def build_suggestion_llm(settings: Settings) -> SuggestionLLM:
    mode = settings.suggestion_llm
    if mode == "anthropic" or (mode == "auto" and settings.anthropic_api_key.strip()):
        return AnthropicSuggestionLLM(settings)
    return MockSuggestionLLM()
