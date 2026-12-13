"""Suggestions (Pro): trending products that fit what a shop already sells."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

RunStatus = Literal["profiling", "browsing", "scoring", "linking", "done", "failed"]
SourceStatus = Literal["queued", "searching", "browsing", "extracting", "done", "failed", "skipped"]
Relation = Literal["complement", "substitute", "unrelated"]
ShelfSource = Literal["cameras", "simulator"]
# restock: buy links for items selling out; trending: new products from bestseller lists; all: both.
RunMode = Literal["all", "restock", "trending"]
# How far back Recall's own rank history counts when judging what's climbing.
TrendWindow = Literal["week", "month"]
# Which store list a product came from. best_sellers: updated hourly from recent
# sales; movers: biggest rank gainers in the last 24 h (Amazon); trending: a
# store's trending page; new_releases: Amazon Hot New Releases.
ListKind = Literal["best_sellers", "movers", "new_releases", "trending"]


class CategoryShare(BaseModel):
    name: str
    share: float = Field(ge=0, le=1)  # share of the shelf
    items: list[str] = Field(default_factory=list)


class BuyLink(BaseModel):
    """Where to get a suggested product. `verified`: String opened the page and
    it shows this product; "search" links go to the store's search results."""

    kind: Literal["product", "search"] = "product"
    source: str
    url: str
    title: str | None = None
    price: float | None = None
    currency: str | None = None
    in_stock: bool | None = None
    verified: bool = False
    checked_at: datetime | None = None


class Restock(BaseModel):
    """Something the shop already sells that is running low: where to buy more,
    at what price, and whether it is trending online too."""

    name: str
    category: str | None = None
    stock: int | None = None
    max: int | None = None
    sold_share: float = Field(default=0, ge=0, le=1)  # share of the shelf gone
    shop_price: float | None = None
    margin: float | None = None  # shop price vs the wholesale price, 0-1
    trending: str | None = None  # e.g. "#3 on amazon.com"
    reason: str = ""
    buy: BuyLink | None = None
    wholesale: BuyLink | None = None


class ShopProfile(BaseModel):
    """What kind of shop this is, built from what the cameras see on the shelves."""

    store_type: str
    categories: list[CategoryShare] = Field(default_factory=list)
    price_band: str | None = None
    stocked: list[str] = Field(default_factory=list)
    # Labels too generic to say much (e.g. "bottle"); lower the confidence.
    coarse_labels: list[str] = Field(default_factory=list)
    confidence: float = Field(default=0.5, ge=0, le=1)
    summary: str = ""
    source: ShelfSource = "cameras"
    store_name: str | None = None
    # Products selling fastest (most of the shelf gone); complements of these rank higher.
    fast_movers: list[str] = Field(default_factory=list)
    # Items already on the shelves that are running low (filled in with links by a run).
    restock: list[Restock] = Field(default_factory=list)


class ShelfProduct(BaseModel):
    """A product on a shelf, sent by the store simulator (or any other client)."""

    name: str = Field(min_length=1, max_length=120)
    category: str | None = Field(default=None, max_length=60)
    price: float | None = Field(default=None, ge=0)
    stock: int | None = Field(default=None, ge=0)
    max: int | None = Field(default=None, ge=0)


class SuggestionRequest(BaseModel):
    """Where the shelf contents come from. "cameras" reads what Recall has seen;
    "simulator" uses the products sent in `products`."""

    source: ShelfSource = "cameras"
    mode: RunMode = "all"
    window: TrendWindow = "week"
    store_name: str | None = Field(default=None, max_length=80)
    products: list[ShelfProduct] = Field(default_factory=list, max_length=500)


class Offer(BaseModel):
    """One product as one store lists it."""

    name: str
    brand: str | None = None
    gtin: str | None = None
    category: str | None = None
    price: float | None = None
    currency: str | None = None
    best_sellers_rank: int | None = None
    rank_category: str | None = None
    rating: float | None = None
    review_count: int | None = None
    url: str | None = None
    source: str
    list_kind: ListKind = "best_sellers"
    fetched_at: datetime


class SourceRun(BaseModel):
    # trend: reading a bestseller page; link: finding where to buy one suggestion
    kind: Literal["trend", "link"] = "trend"
    source: str
    category: str  # for kind "link": the product being looked up
    query: str
    list_kind: ListKind | None = None  # kind "trend": which store list
    status: SourceStatus = "queued"
    page_url: str | None = None
    watch_url: str | None = None
    offers: int = 0
    error: str | None = None


class Evidence(BaseModel):
    source: str
    url: str | None = None
    rank: int | None = None
    rank_category: str | None = None
    rank_change: int | None = None  # positive = climbed within the trend window
    list_kind: ListKind = "best_sellers"
    price: float | None = None
    fetched_at: datetime


class Suggestion(BaseModel):
    key: str
    name: str
    brand: str | None = None
    category: str | None = None
    price: float | None = None
    currency: str | None = None
    margin: float | None = None  # share of the retail price, 0-1
    relation: Relation
    pairs_with: list[str] = Field(default_factory=list)
    score: float
    scores: dict[str, float] = Field(default_factory=dict)  # trend, fit, margin, demand
    stores: int = 1
    trend_reason: str = ""
    climbing: bool = False  # rose in rank within the run's trend window
    fit_reason: str = ""
    evidence: list[Evidence] = Field(default_factory=list)
    buy: BuyLink | None = None  # retail product page
    wholesale: BuyLink | None = None  # supplier page, for stocking in bulk


class SuggestionRun(BaseModel):
    id: str
    status: RunStatus
    llm: str
    mode: RunMode = "all"
    window: TrendWindow = "week"
    profile: ShopProfile | None = None
    sources: list[SourceRun] = Field(default_factory=list)
    suggestions: list[Suggestion] = Field(default_factory=list)
    restock: list[Restock] = Field(default_factory=list)
    error: str | None = None
    created_at: datetime
    finished_at: datetime | None = None


class ProfilePreview(BaseModel):
    profile: ShopProfile
    llm: str
    string_configured: bool
    max_browsers: int
