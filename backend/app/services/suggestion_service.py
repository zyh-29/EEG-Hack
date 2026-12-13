"""Suggestions (Business plan): a localized assortment-planning assistant for shops.

One run:
  1. profiling  What the cameras see on the shelves becomes a category profile
                of the shop (the shop has no sales history, so this is the input).
  2. browsing   For each top category and each store, String finds the store's
                bestseller page and a cloud browser reads it (live view links
                are shown while it works). Products come back in one schema.
  3. scoring    Offers are matched across stores, related to the shelf
                (complement / substitute) and scored for trend, fit, margin
                and demand. Every suggestion keeps its sources.
  4. linking    For each suggestion String finds the exact product page on a
                store (Buy) and on a supplier site (Wholesale), opens it and
                confirms the product, price and stock. Links only open the
                store's page; Recall never adds to cart or buys anything.

Runs execute in the background; the API returns at once and the page polls.
"""

from __future__ import annotations

import asyncio
import logging
import random
import re
import uuid
from datetime import UTC, datetime, timedelta
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import quote_plus, urljoin, urlparse

from app.core.config import Settings
from app.core.errors import ConfigurationError, NotFoundError
from app.repositories import Repositories
from app.schemas.suggestions import (
    BuyLink,
    Evidence,
    Offer,
    Restock,
    ProfilePreview,
    ShopProfile,
    SourceRun,
    Suggestion,
    SuggestionRequest,
    SuggestionRun,
)
from app.services.memory_service import MemoryService
from app.services.string_service import (
    PRODUCT_LIST_SCHEMA,
    PRODUCT_PAGE_SCHEMA,
    BrowserVisit,
    StringClient,
    StringError,
)
from app.services.suggestion_llm import SuggestionLLM
from app.services.suggestion_llm import _singular, tokens
from app.services.suggestion_scoring import (
    jaccard,
    list_name,
    match_offers,
    pick_varied,
    product_key,
    rank_source,
    score_candidates,
)

logger = logging.getLogger(__name__)

MAX_CATEGORIES = 3  # shelf categories searched per run (fast sellers' first, then the biggest)
TOP_N = 20  # products kept from the top of each store list
SUGGESTIONS = 8  # products picked (at random, weighted by score) per run
FALLBACKS = 2  # other store lists tried for a category when the random pick fails
WINDOW_DAYS = {"week": 7, "month": 30}
# Store lists that are recent by definition, and the web search used as a backup
# when a list's known address doesn't work.
LIST_QUERY = {
    "best_sellers": "best sellers {cat}",
    "movers": "movers and shakers {cat}",
    "new_releases": "hot new releases {cat}",
    "trending": "trending {cat}",
}
# Walmart's best-seller search is left out: on live String it came back empty
# twice and its page took ~50 s to load, so it is only reached by web search.
STORE_LISTS = {"amazon.com": ("best_sellers", "movers", "new_releases")}
DEFAULT_LISTS = ("best_sellers",)
# Amazon list sections by the words in a shelf category (first match wins).
AMAZON_SECTIONS: list[tuple[tuple[str, ...], str]] = [
    (("phone", "mobile", "cell"), "wireless"),
    (("kitchen", "dining", "mug", "cookware"), "kitchen"),
    (("home", "decor", "furniture", "garden"), "home-garden"),
    (("electronic", "tech", "computer", "audio", "camera"), "electronics"),
    (("apparel", "clothing", "fashion", "shoe", "clothes"), "fashion"),
    (("grocery", "food", "snack", "drink", "beverage", "pantry"), "grocery"),
    (("beauty", "cosmetic", "skincare", "makeup"), "beauty"),
    (("health", "pharmacy", "personal care", "household"), "hpc"),
    (("toy", "game", "kids"), "toys-and-games"),
    (("sport", "outdoor", "fitness"), "sporting-goods"),
    (("office", "school", "stationery"), "office-products"),
    (("book",), "books"),
    (("tool", "hardware", "diy"), "hi"),
    (("pet",), "pet-supplies"),
    (("baby",), "baby-products"),
    (("auto", "car"), "automotive"),
]
AMAZON_LIST_PATH = {"best_sellers": "Best-Sellers/zgbs", "movers": "gp/movers-and-shakers", "new_releases": "gp/new-releases"}
STORE_MATCH = 0.6  # share of a product's name words a search-page result must contain
LINK_BUDGET = 15.0  # seconds for one Buy or Wholesale lookup; then the store's search link
MAX_CANDIDATES = 40  # sent to the LLM for complement/substitute judgement
SHELF_WEIGHT = 3  # a marked shelf product counts more than a loose detection
IGNORED_LABELS = {"person", "people", "hand", "face"}
MAX_RESTOCK = 5  # low-stock items looked up per run
RESTOCK_AT = 0.5  # share of the shelf sold before an item counts as running low
SAME_PRODUCT = 0.3  # title overlap at which a product page counts as the suggested item
QUERY_WORDS = 7  # product searches use the brand and the first words of the name
LINK_SEARCHES = 4  # String searches at once (a busy reply waits and retries once)
FETCHES = 6  # String extract requests at once (they don't use a browser)
VISIT_GRACE = 2.0  # seconds an open live browser keeps showing once the products are already in

# A store's own search page: the fallback when no exact product page was found.
STORE_SEARCH = {
    "amazon.com": "https://www.amazon.com/s?k={q}",
    "target.com": "https://www.target.com/s?searchTerm={q}",
    "walmart.com": "https://www.walmart.com/search?q={q}",
    "bestbuy.com": "https://www.bestbuy.com/site/searchpage.jsp?st={q}",
    "alibaba.com": "https://www.alibaba.com/trade/search?SearchText={q}",
}


def _now() -> datetime:
    return datetime.now(UTC)


def list_url(store: str, kind: str, category: str) -> str | None:
    """The known address of a store list, so no web search is needed to find it."""
    cat = category.lower()
    if store == "amazon.com" and kind in AMAZON_LIST_PATH:
        section = next((slug for words, slug in AMAZON_SECTIONS if any(w in cat for w in words)), None)
        base = f"https://www.amazon.com/{AMAZON_LIST_PATH[kind]}"
        return f"{base}/{section}" if section else base
    return None


def _domain(url: str) -> str:
    host = urlparse(url).netloc.lower()
    return host[4:] if host.startswith("www.") else host


def _num(value: Any) -> float | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    if isinstance(value, str):
        cleaned = "".join(ch for ch in value if ch.isdigit() or ch == ".")
        try:
            return float(cleaned) if cleaned else None
        except ValueError:
            return None
    return None


def _absolute(url: Any, page_url: str | None) -> str | None:
    """Store pages often link products with relative paths ("/dp/B0..."): make them full URLs."""
    if not isinstance(url, str) or not url.strip():
        return None
    url = url.strip()
    if url.startswith("http"):
        return url
    if page_url and (url.startswith("/") or not url.startswith(("javascript:", "#", "mailto:"))):
        return urljoin(page_url, url)
    return None


def to_offer(raw: dict[str, Any], source: str, fetched_at: datetime, page_url: str | None = None) -> Offer | None:
    name = str(raw.get("name") or "").strip()
    if not name:
        return None
    rank = _num(raw.get("rank"))
    reviews = _num(raw.get("reviewCount"))
    rating = _num(raw.get("rating"))
    return Offer(
        name=name[:200],
        brand=(str(raw["brand"]).strip() or None) if raw.get("brand") else None,
        gtin=str(raw["gtin"]) if raw.get("gtin") else None,
        category=raw.get("category") or None,
        price=_num(raw.get("price")),
        currency=raw.get("currency") or None,
        best_sellers_rank=int(rank) if rank and rank >= 1 else None,
        rank_category=raw.get("rankCategory") or None,
        rating=rating if rating is not None and 0 <= rating <= 5 else None,
        review_count=int(reviews) if reviews is not None else None,
        url=_absolute(raw.get("url"), page_url),
        source=source,
        fetched_at=fetched_at,
    )


def search_name(name: str, brand: str | None) -> str:
    """A short search phrase for a product: brand plus the first words of its
    name, without the marketing tail ("Hanes Men's Hoodie - EcoSmart Fleece |
    Pullover..." -> "Hanes Mens Hoodie EcoSmart Fleece Hoodie")."""
    head = re.split(r"[|(\[]", name, maxsplit=1)[0].replace("'", "").replace("’", "")
    words = re.findall(r"[A-Za-z0-9][A-Za-z0-9.+-]*", head)
    if brand and brand.lower() not in " ".join(words).lower():
        words = re.findall(r"[A-Za-z0-9]+", brand) + words
    return " ".join(words[:QUERY_WORDS])


def _looks_like_product(url: str) -> bool:
    """Not a store's search results or a category / bestseller listing."""
    path = urlparse(url).path.lower().rstrip("/")
    if "/p/" in path or "/dp/" in path or "/ip/" in path:
        return True
    listing = ("/s", "/search", "/b", "/browse", "/zgbs", "/best-sellers", "/bestsellers", "/gp/bestsellers")
    return not any(path == seg or path.startswith(seg + "/") for seg in listing) and "/search" not in path


class SuggestionService:
    def __init__(
        self,
        settings: Settings,
        repos: Repositories,
        memory: MemoryService,
        llm: SuggestionLLM,
        client: StringClient | None,
    ) -> None:
        self.settings = settings
        self.repos = repos
        self.memory = memory
        self.llm = llm
        self.client = client
        self._live: dict[str, SuggestionRun] = {}  # run id -> run while it executes
        self._owner: dict[str, str] = {}  # run id -> user id
        self._tasks: set[asyncio.Task] = set()
        self._search_gate = asyncio.Semaphore(LINK_SEARCHES)
        self._fetch_gate = asyncio.Semaphore(FETCHES)
        self._browsers: asyncio.Semaphore | None = None
        self.rng = random.Random()
        self._store_failures: dict[str, int] = {}  # store -> recent failed list reads

    # --- inputs ---------------------------------------------------------------
    def shelf_labels(self, user_id: str) -> dict[str, int]:
        labels: dict[str, int] = {}
        for obj in self.memory.list_objects(user_id).items:
            name = obj.name.strip()
            if name and name.lower() not in IGNORED_LABELS:
                labels[name] = labels.get(name, 0) + 1
        for shelf in self.repos.inventory.list(user_id):
            name = str(shelf.get("product") or "").strip()
            if name:
                labels[name] = labels.get(name, 0) + SHELF_WEIGHT
        return labels

    def camera_restock(self, user_id: str) -> list[Restock]:
        """Inventory shelves the cameras measure as low or empty."""
        out = []
        for shelf in self.repos.inventory.list(user_id):
            name = str(shelf.get("product") or "").strip()
            level = shelf.get("level")
            if name and shelf.get("status") in ("low", "empty") and isinstance(level, int):
                out.append(Restock(name=name, stock=level, max=100, sold_share=max(0.0, min(1.0, 1 - level / 100))))
        out.sort(key=lambda r: -r.sold_share)
        for r in out:
            r.reason = f"Shelf is {r.stock}% full."
        return out[:MAX_RESTOCK]

    async def build_profile(self, user_id: str, req: SuggestionRequest | None = None) -> ShopProfile:
        """The shop profile from the cameras, or from the products a client sent
        (the store simulator sends its shelves, departments, prices and stock)."""
        if req is None or req.source == "cameras":
            labels = await asyncio.to_thread(self.shelf_labels, user_id)
            profile = await self.llm.profile(labels)
            profile.restock = await asyncio.to_thread(self.camera_restock, user_id)
            return profile
        low: list[Restock] = []
        labels: dict[str, int] = {}
        groups: dict[str, str] = {}
        sold: dict[str, float] = {}
        prices: list[float] = []
        for p in req.products:
            name = " ".join(p.name.split())
            labels[name] = labels.get(name, 0) + max(1, p.max or 1)  # shelf space
            if p.category:
                groups[name] = p.category
            if p.price is not None:
                prices.append(p.price)
            if p.max and p.stock is not None:
                sold[name] = max(0.0, min(1.0, 1 - p.stock / p.max))
                if sold[name] >= RESTOCK_AT:
                    low.append(
                        Restock(
                            name=name, category=p.category, stock=p.stock, max=p.max, sold_share=round(sold[name], 3),
                            shop_price=p.price, reason=f"{p.stock} of {p.max} left on the shelf.",
                        )
                    )
        profile = await self.llm.profile(labels, groups)
        profile.source = req.source
        profile.store_name = req.store_name
        profile.fast_movers = [n for n, s in sorted(sold.items(), key=lambda kv: -kv[1]) if s >= 0.3][:5]
        profile.restock = sorted(low, key=lambda r: -r.sold_share)[:MAX_RESTOCK]
        if prices and not profile.price_band:
            prices.sort()
            lo, hi = prices[len(prices) // 10], prices[min(len(prices) - 1, len(prices) * 9 // 10)]
            profile.price_band = f"mostly ${lo:,.0f}–${hi:,.0f}"
        if req.store_name and profile.summary.startswith("Looks like"):
            profile.summary = f"{req.store_name} looks like a {profile.store_type}."
        return profile

    async def preview(self, user_id: str, req: SuggestionRequest | None = None) -> ProfilePreview:
        return ProfilePreview(
            profile=await self.build_profile(user_id, req),
            llm=self.llm.name,
            string_configured=self.client is not None,
            max_browsers=self.settings.string_max_browsers,
        )

    # --- runs -------------------------------------------------------------------
    def _repo(self):
        if self.repos.suggestions is None:
            raise ConfigurationError("Suggestions storage is not configured.")
        return self.repos.suggestions

    def _save(self, user_id: str, run: SuggestionRun) -> None:
        self._repo().save_run(user_id, run.id, run.status, run.model_dump(mode="json"), run.created_at.isoformat())

    async def start(self, user_id: str, req: SuggestionRequest | None = None) -> SuggestionRun:
        mode = req.mode if req is not None else "all"
        for run_id, run in self._live.items():
            if self._owner.get(run_id) == user_id and run.mode == mode:
                return run  # one run of each kind at a time per shop
        if self.client is None:
            raise ConfigurationError(
                "Suggestions need String to read store sites. Set STRING_API_KEY in backend/.env "
                "(free credits: sign up at usestring.ai with a .edu email)."
            )
        run = SuggestionRun(
            id=str(uuid.uuid4()), status="profiling", llm=self.llm.name, mode=mode,
            window=req.window if req is not None else "week", created_at=_now(),
        )  # fmt: skip
        self._live[run.id] = run
        self._owner[run.id] = user_id
        await asyncio.to_thread(self._save, user_id, run)
        task = asyncio.create_task(self._execute(user_id, run, req))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return run

    def get(self, user_id: str, run_id: str) -> SuggestionRun:
        live = self._live.get(run_id)
        if live is not None and self._owner.get(run_id) == user_id:
            return live
        data = self._repo().get_run(user_id, run_id)
        if data is None:
            raise NotFoundError("Suggestion run not found.")
        return SuggestionRun.model_validate(data)

    def latest(self, user_id: str, mode: str | None = None) -> SuggestionRun | None:
        for run_id, run in self._live.items():
            if self._owner.get(run_id) == user_id and (mode is None or run.mode == mode):
                return run
        data = self._repo().latest_run(user_id, mode=mode)
        return SuggestionRun.model_validate(data) if data else None

    def _browser_gate(self) -> asyncio.Semaphore:
        """One browser limit shared by every run, so Restock and Trending running
        together stay within the String plan's concurrent browsers."""
        if self._browsers is None:
            self._browsers = asyncio.Semaphore(self.settings.string_max_browsers)
        return self._browsers

    async def wait(self) -> None:
        """Tests: let background runs finish."""
        while self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)

    async def _execute(self, user_id: str, run: SuggestionRun, req: SuggestionRequest | None = None) -> None:
        try:
            run.profile = await self.build_profile(user_id, req)
            want_trending = run.mode in ("all", "trending")
            want_restock = run.mode in ("all", "restock")
            run.restock = [r.model_copy() for r in run.profile.restock] if want_restock else []
            if not run.profile.stocked:
                if req is not None and req.source == "simulator":
                    raise ValueError("The store simulator has no products on its shelves.")
                raise ValueError("Recall hasn't seen any products on your shelves yet. Point a camera at them first.")
            if run.mode == "restock" and not run.restock:
                raise ValueError(
                    "Nothing is selling out yet. Restock looks for products with at least half of the shelf sold."
                )

            limit = self._browser_gate()
            offers: list[Offer] = []
            if want_trending:
                plan = self._plan(run.profile)
                run.status = "browsing"
                await asyncio.to_thread(self._save, user_id, run)
                results = await asyncio.gather(*(self._browse_category(run, cat, lists, limit) for cat, lists in plan))
                offers = [o for batch in results for o in batch]
                if not offers and not run.restock:
                    errors = {s.error for s in run.sources if s.error}
                    raise ValueError(
                        "No products came back from the stores. " + (" ".join(sorted(errors)) if errors else "")
                    )
                run.status = "scoring"
                await asyncio.to_thread(self._save, user_id, run)
                run.suggestions = await self._score(user_id, run.profile, offers, run.window)

            run.status = "linking"
            list_pages = {s.page_url for s in run.sources if s.page_url}
            await asyncio.to_thread(self._save, user_id, run)
            await asyncio.gather(
                *(self._link(run, s, list_pages, limit) for s in run.suggestions),
                *(self._link_restock(run, r, offers, limit) for r in run.restock),
            )
            run.status = "done"
        except Exception as exc:  # noqa: BLE001 - a run reports its failure instead of crashing
            logger.warning("Suggestion run %s failed: %s", run.id, exc)
            run.status = "failed"
            run.error = getattr(exc, "message", None) or str(exc)
        finally:
            run.finished_at = _now()
            try:
                await asyncio.to_thread(self._save, user_id, run)
            finally:
                self._live.pop(run.id, None)
                self._owner.pop(run.id, None)

    def _plan(self, profile: ShopProfile) -> list[tuple[str, list[tuple[str, str]]]]:
        """For each shelf category, the store lists to read, best first: one random
        pick, then the fallbacks. Different categories prefer different stores, and
        a store whose list failed recently goes to the back."""
        suppliers = set(self._suppliers())
        sources = [s.strip().lower() for s in self.settings.suggestion_sources.split(",") if s.strip()]
        retail = [s for s in sources if s not in suppliers] or sources
        lists = [(store, kind) for store in retail for kind in STORE_LISTS.get(store, DEFAULT_LISTS)]
        # Categories of the fast sellers first (that's where demand is), then the biggest.
        fast = [c.name for c in profile.categories if set(c.items) & set(profile.fast_movers)]
        ordered = list(dict.fromkeys(fast + [c.name for c in profile.categories]))
        cats = ordered[:MAX_CATEGORIES] or [profile.store_type]
        used: set[str] = set()
        plan: list[tuple[str, list[tuple[str, str]]]] = []
        for cat in cats:
            jitter = {pair: self.rng.random() for pair in lists}
            options = sorted(
                lists,
                key=lambda p: (
                    self._store_failures.get(p[0], 0) > 0,  # failed recently: last
                    list_url(p[0], p[1], cat) is None,  # needs a slow web search to find: after the rest
                    p[0] in used,  # another category already reads this store
                    jitter[p],
                ),
            )[: 1 + FALLBACKS]
            if options:
                used.add(options[0][0])
            plan.append((cat, options))
        return plan

    async def _browse_category(
        self, run: SuggestionRun, cat: str, lists: list[tuple[str, str]], limit: asyncio.Semaphore
    ) -> list[Offer]:
        """Read the category's random store list; if it fails, the next one."""
        for store, kind in lists:
            src = SourceRun(
                source=store, category=cat, list_kind=kind, query=f"{LIST_QUERY[kind].format(cat=cat)} site:{store}"
            )
            run.sources.append(src)
            offers = await self._browse(src, limit)
            if offers:
                self._store_failures.pop(store, None)
                return offers
            self._store_failures[store] = self._store_failures.get(store, 0) + 1
        return []

    async def _browse(self, src: SourceRun, limit: asyncio.Semaphore) -> list[Offer]:
        """Read one store list: its known address first, a web search as the backup."""
        assert self.client is not None
        try:
            known = list_url(src.source, src.list_kind or "best_sellers", src.category)
            if known:
                # A list with a known address that comes back empty goes straight to
                # the next list: a web search for it took ~30 s on live String.
                return await self._read_list(src, known, limit)
            src.status = "searching"
            hits = await self._search(src.query)
            page = next((h.url for h in hits if _domain(h.url).endswith(src.source) and h.url != known), None)
            if page is None:
                src.status = "failed" if known else "skipped"
                src.error = src.error or f"No {src.list_kind or 'bestseller'} page found on {src.source}."
                return []
            src.error = None
            return await self._read_list(src, page, limit)
        except StringError as exc:
            src.status = "failed"
            src.error = exc.message
            return []
        except Exception as exc:  # noqa: BLE001 - one store failing never stops the rest
            logger.warning("Browsing %s failed: %s", src.source, exc)
            src.status = "failed"
            src.error = f"{src.source}: {exc}"[:300]
            return []

    async def _read_list(self, src: SourceRun, page: str, limit: asyncio.Semaphore) -> list[Offer]:
        src.page_url = page
        src.status = "extracting"
        fetched = _now()
        data, text, error = await self._read(page, PRODUCT_LIST_SCHEMA, src, limit, need_text=lambda d: not _products(d))
        if error is not None:
            if error.reason in ("no_balance", "auth"):
                raise error
            logger.warning("String extraction failed for %s: %s", page, error.message)
        raw = _products(data)
        if not raw and text:
            raw = await self.llm.extract_offers(text, page)
        offers = [o for o in (to_offer(r, src.source, fetched, page) for r in raw) if o and _meaningful(o.name)]
        for o in offers:
            o.list_kind = src.list_kind or "best_sellers"
        # The top of the list only (unranked products keep the page's order).
        offers = sorted(offers, key=lambda o: o.best_sellers_rank or 10_000)[:TOP_N]
        src.offers = len(offers)
        src.status = "done" if offers else "failed"
        src.error = None if offers else f"Couldn't read products from {src.source}."
        return offers

    # --- where to buy ------------------------------------------------------------
    def _suppliers(self) -> list[str]:
        return [s.strip().lower() for s in self.settings.suggestion_supplier_sources.split(",") if s.strip()]

    async def _link(self, run: SuggestionRun, s: Suggestion, list_pages: set[str], limit: asyncio.Semaphore) -> None:
        """Find and confirm the Buy (retail) and Wholesale (supplier) pages for one suggestion."""
        suppliers = self._suppliers()
        retail = [e for e in sorted(s.evidence, key=lambda e: e.rank or 10_000) if e.source not in suppliers]
        stores = list(dict.fromkeys(e.source for e in retail))
        known = next(
            (e for e in retail if e.url and e.url.startswith("http") and e.url not in list_pages and _looks_like_product(e.url)),
            None,
        )  # the store's list already links straight to the product: no search needed
        tile = SourceRun(kind="link", source=stores[0] if stores else "", category=s.name, query="")
        run.sources.append(tile)
        (buy, buy_error), (wholesale, _) = await asyncio.gather(
            _attempt(self._list_link(tile, s, known), f"Buy link for {s.name}")
            if known
            else _attempt(self._find_link(tile, s, stores, limit, browse=True), f"Buy link for {s.name}"),
            _attempt(self._find_link(None, s, suppliers, limit, browse=False), f"Wholesale link for {s.name}")
            if suppliers
            else _none(),
        )
        s.buy = buy
        if buy_error:
            tile.error = buy_error
        if s.buy is None and stores:
            s.buy = self._search_link(stores[0], s)
            tile.error = tile.error or f"No exact page found; linking to {stores[0]} search."
        tile.status = "done" if s.buy and s.buy.kind == "product" else "failed"
        tile.page_url = s.buy.url if s.buy else None
        if s.buy and s.buy.verified and s.buy.price is not None:
            s.price, s.currency = s.buy.price, s.buy.currency or s.currency
        if suppliers:
            s.wholesale = wholesale or self._search_link(suppliers[0], s)
            if s.wholesale.price and s.price and s.margin is None and s.wholesale.verified:
                s.margin = round(max(0.0, min(1.0, (s.price - s.wholesale.price) / s.price)), 3)

    async def _link_restock(self, run: SuggestionRun, r: Restock, offers: list[Offer], limit: asyncio.Semaphore) -> None:
        """Where to buy more of something the shop already sells, and is it trending?"""
        suppliers = self._suppliers()
        stores = [x.strip().lower() for x in self.settings.suggestion_sources.split(",") if x.strip() and x.strip().lower() not in suppliers]
        item = Suggestion(key=f"restock:{r.name}", name=r.name, relation="complement", score=0)
        mine = {_singular(t) for t in tokens(r.name)}
        seen = [o for o in offers if o.best_sellers_rank and jaccard(mine, {_singular(t) for t in tokens(o.name)}) >= 0.5]
        if seen:
            top = min(seen, key=lambda o: o.best_sellers_rank or 0)
            r.trending = f"#{top.best_sellers_rank} on {top.source}"
        tile = SourceRun(kind="link", source=stores[0] if stores else "", category=f"Restock: {r.name}", query="")
        run.sources.append(tile)
        (buy, buy_error), (wholesale, _) = await asyncio.gather(
            _attempt(self._find_link(tile, item, stores, limit, browse=True), f"Restock link for {r.name}"),
            _attempt(self._find_link(None, item, suppliers, limit, browse=False), f"Restock wholesale for {r.name}")
            if suppliers
            else _none(),
        )
        r.buy = buy
        if buy_error:
            tile.error = buy_error
        if r.buy is None and stores:
            r.buy = self._search_link(stores[0], item)
            tile.error = tile.error or f"No exact page found; linking to {stores[0]} search."
        tile.status = "done" if r.buy and r.buy.kind == "product" else "failed"
        if suppliers:
            r.wholesale = wholesale or self._search_link(suppliers[0], item)
            if r.wholesale.verified and r.wholesale.price and r.shop_price:
                r.margin = round(max(0.0, min(1.0, (r.shop_price - r.wholesale.price) / r.shop_price)), 3)

    async def _list_link(self, tile: SourceRun, s: Suggestion, e: Evidence) -> BuyLink:
        """The product's own link from the store list it was picked from."""
        tile.source, tile.page_url = e.source, e.url
        tile.query = f"From {list_name(e.source, e.list_kind)}"
        return BuyLink(
            kind="product", source=e.source, url=e.url or "", title=s.name, price=e.price,
            currency=s.currency, verified=True, checked_at=e.fetched_at,
        )  # fmt: skip

    async def _find_link(
        self, tile: SourceRun | None, s: Suggestion, stores: list[str], limit: asyncio.Semaphore, browse: bool
    ) -> BuyLink | None:
        """Where to buy: the best match on the store's own search page (one page
        read), within LINK_BUDGET. Nothing found in time -> None, and the caller
        links to the store's search results instead."""

        async def look() -> BuyLink | None:
            for store in stores[:2]:
                link = await self._store_page_link(tile, s, store, limit, browse)
                if link is not None:
                    return link
            return None

        try:
            return await asyncio.wait_for(look(), timeout=LINK_BUDGET)
        except asyncio.TimeoutError:  # noqa: UP041 - the same as TimeoutError from Python 3.11
            if tile is not None:
                tile.error = f"No match within {LINK_BUDGET:.0f} s"
            return None

    async def _store_page_link(
        self, tile: SourceRun | None, s: Suggestion, store: str, limit: asyncio.Semaphore, browse: bool
    ) -> BuyLink | None:
        """Read the store's search results for the product and take the best match."""
        page = self._search_link(store, s).url
        if tile:
            tile.status, tile.source, tile.page_url = "extracting", store, page
            tile.query = f"{store} search: {search_name(s.name, s.brand)}"
        fetched = _now()
        data, _, error = await self._read(page, PRODUCT_LIST_SCHEMA, tile if browse else None, limit)
        if error is not None:
            if error.reason in ("no_balance", "auth"):
                raise error
            logger.warning("Reading %s search for %s failed: %s", store, s.name, error.message)
            return None
        offers = [o for o in (to_offer(r, store, fetched, page) for r in _products(data)) if o]
        wanted = {_singular(t) for t in tokens(s.name)}
        if not offers or not wanted:
            return None

        def overlap(o: Offer) -> float:
            return len(wanted & {_singular(t) for t in tokens(o.name)}) / len(wanted)

        best = max(offers, key=overlap)
        if overlap(best) < STORE_MATCH:
            return None
        product = bool(best.url) and _looks_like_product(best.url or "")
        return BuyLink(
            kind="product" if product else "search", source=store, url=best.url if product else page,
            title=best.name, price=best.price, currency=best.currency, verified=True, checked_at=fetched,
        )  # fmt: skip

    async def _find_page(
        self,
        tile: SourceRun | None,
        s: Suggestion,
        stores: list[str],
        url: str | None,
        limit: asyncio.Semaphore,
        browse: bool,
    ) -> BuyLink | None:
        assert self.client is not None
        name = search_name(s.name, s.brand)
        candidates: list[tuple[str, str]] = [(_domain(url), url)] if url else []
        if not candidates:
            candidates = await self._find_candidates(tile, name, stores[:2])
        if not candidates:
            return None
        store, page = candidates[0]
        store = next((x for x in stores if store.endswith(x)), store)
        if tile:
            tile.status, tile.source, tile.page_url = "extracting", store, page
        data, _, error = await self._read(page, PRODUCT_PAGE_SCHEMA, tile if browse else None, limit)
        if error is not None:
            raise error
        data = data or {}
        title = str(data.get("name") or "").strip() or None
        same = bool(title) and jaccard(
            {_singular(t) for t in tokens(title)}, {_singular(t) for t in tokens(s.name)}
        ) >= SAME_PRODUCT
        stock = data.get("inStock")
        return BuyLink(
            kind="product",
            source=store,
            url=page,
            title=title,
            price=_num(data.get("price")) if same else None,
            currency=(data.get("currency") or None) if same else None,
            in_stock=stock if isinstance(stock, bool) and same else None,
            verified=same,
            checked_at=_now(),
        )

    async def _find_candidates(self, tile: SourceRun | None, name: str, stores: list[str]) -> list[tuple[str, str]]:
        """Search the stores in parallel: the tight query first, then the store name as
        a plain word (some searches return nothing with site: and a long name)."""
        errors: list[BaseException] = []
        for make in (lambda st: f"{name} site:{st}", lambda st: f"{name} {st.split('.')[0]}"):
            queries = [(st, make(st)) for st in stores]
            if not queries:
                break
            if tile:
                tile.status, tile.source, tile.query = "searching", queries[0][0], queries[0][1]
            results = await asyncio.gather(*(self._search(q) for _, q in queries), return_exceptions=True)
            for (store, _), hits in zip(queries, results):  # store order = preference
                if isinstance(hits, BaseException):
                    if isinstance(hits, StringError) and hits.reason in ("no_balance", "auth"):
                        raise hits
                    errors.append(hits)
                    continue
                page = next((h.url for h in hits if _domain(h.url).endswith(store) and _looks_like_product(h.url)), None)
                if page:
                    return [(store, page)]
        if errors:
            raise errors[0]
        return []

    async def _read(
        self,
        page: str,
        schema: dict[str, Any],
        tile: SourceRun | None,
        limit: asyncio.Semaphore,
        need_text: Callable[[dict | None], bool] = lambda _d: False,
    ) -> tuple[dict | None, str | None, StringError | None]:
        """Extract the page (no browser needed) while a live String browser visits it.

        The extract returns the data; the browser is what the tile's live view shows,
        and its page text is the fallback when the extract comes back empty. Once
        the data is in, a browser that is already open gets VISIT_GRACE seconds
        more; one still waiting for a free slot is not opened at all."""
        assert self.client is not None
        client = self.client
        visit_task: asyncio.Task | None = None
        if tile is not None:

            async def visit() -> BrowserVisit:
                async with limit:
                    tile.status = "browsing"

                    async def on_watch(url: str | None) -> None:
                        tile.watch_url = url

                    return await client.visit(page, on_watch)

            visit_task = asyncio.create_task(visit())
        data: dict | None = None
        error: StringError | None = None
        text: str | None = None
        try:
            try:
                async with self._fetch_gate:
                    data = await client.extract(page, schema)
            except StringError as exc:
                error = exc
            if visit_task is not None:
                failed = error is not None or need_text(data)
                # The page text only helps an LLM that can read products out of it.
                wants_text = failed and self.llm.name != "mock"
                browser_open = tile is not None and tile.status == "browsing" and bool(tile.watch_url)
                if wants_text or (browser_open and not failed):
                    # Never wait long for a slow page (some took ~50 s to load in a browser).
                    await asyncio.wait({visit_task}, timeout=VISIT_GRACE)
                if wants_text and visit_task.done() and not visit_task.cancelled() and visit_task.exception() is None:
                    text = visit_task.result().page_text
        finally:
            if visit_task is not None:
                if not visit_task.done():
                    visit_task.cancel()  # also when this read itself is cut short (link budget)
                await asyncio.gather(visit_task, return_exceptions=True)
        return data, text, error

    async def _search(self, query: str) -> list:
        """String search, a couple at a time, waiting once if String says it's busy."""
        assert self.client is not None
        async with self._search_gate:
            try:
                return await self.client.search(query)
            except StringError as exc:
                if exc.reason != "rate_limited":
                    raise
                await asyncio.sleep(3)
                return await self.client.search(query)

    def _search_link(self, store: str, s: Suggestion) -> BuyLink:
        q = quote_plus(search_name(s.name, s.brand))
        url = STORE_SEARCH.get(store, "https://www.{store}/search?q={q}").format(q=q, store=store)
        return BuyLink(kind="search", source=store, url=url)

    async def _score(self, user_id: str, profile: ShopProfile, offers: list[Offer], window: str = "week"):
        candidates = match_offers(offers)
        suppliers = {s.strip().lower() for s in self.settings.suggestion_supplier_sources.split(",") if s.strip()}
        keys = sorted({product_key(o) for o in offers})
        since = (_now() - timedelta(days=WINDOW_DAYS.get(window, 7))).isoformat()
        previous = await asyncio.to_thread(self._repo().last_ranks, user_id, keys, since)
        names = [c.best.name for c in candidates][:MAX_CANDIDATES]
        relations = await self.llm.relate(profile, names)
        ranked = score_candidates(
            candidates[:MAX_CANDIDATES], profile, relations, previous,
            self.settings.suggestion_weight_map, suppliers, limit=MAX_CANDIDATES, window=window,
        )  # fmt: skip
        suggestions = pick_varied(ranked, SUGGESTIONS, self.rng)
        now = _now().isoformat()
        rows = [
            {"id": str(uuid.uuid4()), "user_id": user_id, "product_key": product_key(o), "source": rank_source(o),
             "rank": o.best_sellers_rank, "seen_at": now}
            for o in offers if o.best_sellers_rank
        ]  # fmt: skip
        await asyncio.to_thread(self._repo().add_ranks, rows)
        return suggestions


__all__ = ["SuggestionService", "product_key", "to_offer"]


def _products(data: dict | None) -> list[dict[str, Any]]:
    return [p for p in (data or {}).get("products", []) if isinstance(p, dict)]


async def _attempt(coro: Awaitable[BuyLink | None], what: str) -> tuple[BuyLink | None, str | None]:
    """Run one link lookup; a failure becomes a message, never a failed run."""
    try:
        return await coro, None
    except Exception as exc:  # noqa: BLE001
        logger.warning("%s failed: %s", what, exc)
        return None, getattr(exc, "message", None) or str(exc)[:200]


async def _none() -> tuple[None, None]:
    return None, None


def _meaningful(name: str) -> bool:
    """A product name that says what it is (not "2 Pack" or "Size 10")."""
    return len(re.findall(r"[A-Za-z]{3,}", name)) >= 2
