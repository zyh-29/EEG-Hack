"""Suggestions (Pro): shop profile, String browsing, matching, scoring, the gate."""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.factory import create_app
from app.repositories.base import utc_now_iso
from app.schemas.suggestions import Offer, ShopProfile
from app.services.string_service import BrowserVisit, HttpStringClient, SearchHit, StringClient, StringError, parse_search
from app.services.suggestion_llm import AnthropicSuggestionLLM, MockSuggestionLLM, category_of
from app.services.suggestion_scoring import match_offers, product_key, rank_scores, score_candidates
from tests.conftest import make_settings
from tests.test_billing import PLANS, SECRET, set_tier

NOW = datetime(2026, 12, 12, tzinfo=UTC)
WEIGHTS = {"trend": 0.4, "fit": 0.35, "margin": 0.1, "demand": 0.15}


def offer(name: str, source: str = "amazon.com", **kw) -> Offer:
    return Offer(name=name, source=source, fetched_at=NOW, **kw)


def phone_shop() -> ShopProfile:
    return asyncio.run(MockSuggestionLLM().profile({"phone case": 6, "screen protector": 3, "cable": 2}))


class FakeString(StringClient):
    """Every store has one bestseller page listing `products[source]`."""

    def __init__(self, products: dict[str, list[dict]], fail: dict[str, StringError] | None = None) -> None:
        self.products = products
        self.fail = fail or {}
        self.visited: list[str] = []
        self.searches: list[str] = []
        self.extracted: list[str] = []
        # A store's own search results page (e.g. amazon.com/s?k=...) -> its products.
        self.search_results: dict[str, list[dict]] = {}
        self.empty_urls: set[str] = set()
        self.no_product_pages: set[str] = set()

    async def search(self, query: str, limit: int = 10) -> list[SearchHit]:
        words, _, site = query.rpartition(" site:")
        self.searches.append(query)
        for prefix in ("best sellers", "movers and shakers", "trending"):
            if query.startswith(prefix):
                return [SearchHit(title=prefix, url=f"https://www.{site}/{prefix.replace(' ', '-')}")]
        if site in self.no_product_pages:
            return []
        slug = "-".join(words.lower().split())
        return [SearchHit(title=words, url=f"https://www.{site}/p/{slug}")]

    async def visit(self, url: str, on_watch) -> BrowserVisit:
        self.visited.append(url)
        await on_watch(f"https://live.example/{len(self.visited)}")
        return BrowserVisit(session_id="s1", watch_url="https://live.example", page_text="page")

    async def extract(self, url: str, schema: dict) -> dict | None:
        site = url.split("//www.", 1)[1].split("/", 1)[0]
        self.extracted.append(url)
        if any(part in url for part in self.empty_urls):
            return {"products": []}
        if site in self.search_results and ("/s?" in url or "search" in url):
            return {"products": self.search_results[site]}
        if "/p/" in url:  # a product page
            name = url.rsplit("/", 1)[-1].replace("-", " ")
            return {"name": name, "price": 7.0 if site == "alibaba.com" else 27.5, "currency": "USD", "inStock": True}
        if site in self.fail:
            raise self.fail[site]
        return {"products": self.products.get(site, [])}


# --- shop profile -------------------------------------------------------------


def test_profile_groups_shelf_labels_into_categories() -> None:
    profile = phone_shop()
    assert profile.store_type == "phone accessories shop"
    assert profile.categories[0].name == "phone accessories"
    assert profile.categories[0].share == 1.0
    assert set(profile.stocked) == {"phone case", "screen protector", "cable"}


def test_coarse_labels_lower_confidence() -> None:
    llm = MockSuggestionLLM()
    sharp = asyncio.run(llm.profile({"phone case": 3, "charger": 2}))
    vague = asyncio.run(llm.profile({"phone case": 3, "bottle": 2}))
    assert vague.coarse_labels == ["bottle"]
    assert vague.confidence < sharp.confidence


def test_empty_shelves_profile() -> None:
    profile = asyncio.run(MockSuggestionLLM().profile({}))
    assert profile.confidence == 0 and profile.categories == []


def test_category_of() -> None:
    assert category_of("Anker MagSafe Charger 15W") == "phone accessories"
    assert category_of("Ceramic coffee mug") == "kitchen"
    assert category_of("Quantum flux widget") is None


# --- complements and substitutes -----------------------------------------------


def test_relate_complement_substitute_unrelated() -> None:
    rel = asyncio.run(
        MockSuggestionLLM().relate(phone_shop(), ["MagSafe wireless charger", "Clear iPhone 16 case", "Lego castle"])
    )
    assert rel["MagSafe wireless charger"][0] == "complement"
    assert rel["Clear iPhone 16 case"][0] == "substitute"
    assert rel["Clear iPhone 16 case"][1] == ["phone case"]
    assert rel["Lego castle"][0] == "unrelated"


def test_anthropic_falls_back_to_rules_when_the_call_fails() -> None:
    settings = Settings(_env_file=None, anthropic_api_key="sk-test")  # type: ignore[call-arg]
    transport = httpx.MockTransport(lambda req: httpx.Response(500))
    llm = AnthropicSuggestionLLM(settings, transport=transport)
    profile = asyncio.run(llm.profile({"phone case": 2}))
    assert profile.store_type == "phone accessories shop"


def test_anthropic_reply_is_used() -> None:
    settings = Settings(_env_file=None, anthropic_api_key="sk-test")  # type: ignore[call-arg]
    seen = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["key"] = req.headers["x-api-key"]
        text = '{"items": [{"name": "Phone grip", "relation": "complement", "pairs_with": ["phone case"], "reason": "Grips go on cases."}]}'
        return httpx.Response(200, json={"content": [{"type": "text", "text": text}]})

    llm = AnthropicSuggestionLLM(settings, transport=httpx.MockTransport(handler))
    rel = asyncio.run(llm.relate(phone_shop(), ["Phone grip"]))
    assert rel["Phone grip"] == ("complement", ["phone case"], "Grips go on cases.")
    assert seen["key"] == "sk-test"


# --- product matching -----------------------------------------------------------


def test_match_by_gtin_then_title() -> None:
    offers = [
        offer("Anker 3-in-1 MagSafe Charger", "amazon.com", brand="Anker", gtin="0194644123456"),
        offer("Anker MagSafe 3 in 1 Charging Station", "target.com", brand="Anker", gtin="194644123456"),
        offer("Belkin BoostCharge MagSafe Charger", "walmart.com", brand="Belkin"),
        offer("BoostCharge MagSafe Charger", "bestbuy.com", brand="Belkin"),
        offer("Anker 3-in-1 MagSafe Charger", "alibaba.com", brand="Anker"),
    ]
    cands = match_offers(offers)
    assert len(cands) == 2
    anker = next(c for c in cands if c.best.brand == "Anker")
    assert anker.stores == {"amazon.com", "target.com", "alibaba.com"}
    assert anker.key.startswith("gtin:")


def test_different_brands_never_merge() -> None:
    cands = match_offers([offer("MagSafe Charger", brand="Anker"), offer("MagSafe Charger", "target.com", brand="Belkin")])
    assert len(cands) == 2


# --- scoring --------------------------------------------------------------------


def test_rank_is_normalised_within_each_list() -> None:
    a = offer("x", "amazon.com", best_sellers_rank=1, rank_category="Chargers")
    b = offer("y", "amazon.com", best_sellers_rank=50, rank_category="Chargers")
    c = offer("z", "target.com", best_sellers_rank=1, rank_category="Chargers")
    scores = rank_scores([a, b, c])
    assert scores[id(a)] == 1.0 and scores[id(c)] == 1.0
    assert scores[id(b)] < 0.1


def score(offers: list[Offer], previous=None, profile=None):
    profile = profile or phone_shop()
    cands = match_offers(offers)
    rel = asyncio.run(MockSuggestionLLM().relate(profile, [c.best.name for c in cands]))
    return score_candidates(cands, profile, rel, previous or {}, WEIGHTS, {"alibaba.com"})


def test_complements_beat_substitutes_and_stocked_items_are_dropped() -> None:
    out = score(
        [
            offer("MagSafe wireless charger", best_sellers_rank=5, rank_category="Phones"),
            offer("Clear iPhone 16 case", best_sellers_rank=1, rank_category="Phones"),
            offer("Screen protector", best_sellers_rank=2, rank_category="Phones"),  # already on the shelf
        ]
    )
    names = [s.name for s in out]
    assert "Screen protector" not in names
    assert names[0] == "MagSafe wireless charger"
    case = next(s for s in out if s.name == "Clear iPhone 16 case")
    assert case.relation == "substitute" and case.score < out[0].score


def test_rank_velocity_and_margin() -> None:
    climbing = offer("MagSafe wireless charger", best_sellers_rank=3, rank_category="Phones", price=30.0)
    flat = offer("USB-C car charger", best_sellers_rank=3, rank_category="Phones", price=30.0)
    supplier = offer("MagSafe wireless charger", "alibaba.com", price=9.0)
    previous = {(product_key(climbing), "amazon.com"): 30, (product_key(flat), "amazon.com"): 3}
    out = {s.name: s for s in score([climbing, flat, supplier], previous)}
    up = out["MagSafe wireless charger"]
    assert up.evidence[0].rank_change == 27
    assert "up 27 places" in up.trend_reason
    assert up.margin == 0.7
    assert up.scores["trend"] > out["USB-C car charger"].scores["trend"]


def test_supplier_only_products_are_not_suggested() -> None:
    assert score([offer("Phone ring holder", "alibaba.com", price=1.0)]) == []


# --- String client --------------------------------------------------------------


def test_parse_search_handles_several_shapes() -> None:
    assert parse_search({"results": [{"title": "A", "url": "https://a.com"}]})[0].url == "https://a.com"
    assert parse_search({"organic": [{"link": "https://b.com"}]})[0].url == "https://b.com"
    assert parse_search([{"url": "ftp://x"}, "junk"]) == []


def test_http_client_errors_and_extraction(tmp_path: Path) -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        assert req.headers["authorization"] == "Bearer str_test"
        if req.url.path.endswith("/search"):
            return httpx.Response(403, json={"reason": "destination_not_allowed"})
        return httpx.Response(200, json={"extracted": False, "reason": "schema_mismatch", "data": "<html>"})

    settings = make_settings(tmp_path, string_api_key="str_test")
    client = HttpStringClient(settings, transport=httpx.MockTransport(handler))
    with pytest.raises(StringError) as err:
        asyncio.run(client.search("x"))
    assert err.value.reason == "not_allowed"
    assert asyncio.run(client.extract("https://a.com", {})) is None


# --- the run, end to end ----------------------------------------------------------

STORES = {
    "amazon.com": [
        {"name": "MagSafe wireless charger", "brand": "Anker", "price": 29.99, "rank": 2, "rankCategory": "Cell Phone Chargers", "rating": 4.6},
        {"name": "Clear iPhone 16 case", "brand": "Spigen", "price": 15.99, "rank": 1, "rankCategory": "Cell Phone Cases"},
    ],
    "target.com": [{"name": "MagSafe Wireless Charger", "brand": "Anker", "price": "$31.99", "rank": 4}],
    "alibaba.com": [{"name": "MagSafe wireless charger", "brand": "Anker", "price": 8.5}],
}


def build(tmp_path: Path, fake: StringClient | None, **overrides) -> TestClient:
    overrides.setdefault("suggestion_sources", "amazon.com,target.com,alibaba.com")
    settings = make_settings(tmp_path, **overrides)
    app = create_app(settings)
    service = app.state.container.suggestions
    service.client = fake
    return TestClient(app)


def stock_shelves(client: TestClient, user_id: str = "00000000-0000-4000-8000-000000000001") -> None:
    repos = client.app.state.container.repos
    for product in ("phone case", "screen protector"):
        repos.inventory.create(
            {"id": str(uuid.uuid4()), "user_id": user_id, "device_id": "cam-1", "product": product,
             "zone": {"x": 0, "y": 0, "width": 0.5, "height": 0.5}, "low_at": 30, "created_at": utc_now_iso()}
        )  # fmt: skip


def run_to_end(client: TestClient) -> dict:
    res = client.post("/api/suggestions/run")
    assert res.status_code == 202, res.text
    run_id = res.json()["id"]
    service = client.app.state.container.suggestions
    client.portal.call(service.wait)  # type: ignore[union-attr]
    return client.get(f"/api/suggestions/{run_id}").json()


def test_run_end_to_end(tmp_path: Path) -> None:
    fake = FakeString(STORES)
    with build(tmp_path, fake) as client:
        stock_shelves(client)
        profile = client.get("/api/suggestions/profile").json()
        assert profile["profile"]["store_type"] == "phone accessories shop"
        assert profile["string_configured"] is True

        run = run_to_end(client)
        assert run["status"] == "done", run
        trend = [s for s in run["sources"] if s["kind"] == "trend"]
        # One store list per category (no fallbacks needed), never the supplier.
        assert len(trend) == len({s["category"] for s in trend}) <= 3
        assert {s["source"] for s in trend} <= {"amazon.com", "target.com"}
        assert all(s["list_kind"] in ("best_sellers", "movers", "new_releases") for s in trend)
        top = run["suggestions"][0]
        assert top["name"].lower() == "magsafe wireless charger"
        assert top["relation"] == "complement"
        assert top["margin"] is not None and top["evidence"]
        assert client.get("/api/suggestions/latest").json()["id"] == run["id"]


def test_rank_climb_within_the_window(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import app.services.suggestion_service as svc

    monkeypatch.setattr(svc, "DEFAULT_LISTS", ("best_sellers",))
    fake = FakeString(STORES)
    with build(tmp_path, fake, suggestion_sources="target.com,alibaba.com") as client:
        stock_shelves(client)
        run_to_end(client)
        fake.products = {**STORES, "target.com": [{**STORES["target.com"][0], "rank": 1}]}
        again = run_to_end(client)
        charger = next(s for s in again["suggestions"] if s["name"].lower() == "magsafe wireless charger")
        assert any(e["rank_change"] == 3 for e in charger["evidence"])
        assert charger["climbing"] is True and "up 3 places this week" in charger["trend_reason"]


def test_week_and_month_windows_use_rank_history(tmp_path: Path) -> None:
    from datetime import timedelta

    with build(tmp_path, FakeString(STORES)) as client:
        repo = client.app.state.container.repos.suggestions
        user = "u1"
        now = datetime.now(UTC)
        repo.add_ranks([
            {"id": "a", "user_id": user, "product_key": "k", "source": "amazon.com", "rank": 30,
             "seen_at": (now - timedelta(days=20)).isoformat()},
            {"id": "b", "user_id": user, "product_key": "k", "source": "amazon.com", "rank": 12,
             "seen_at": (now - timedelta(days=3)).isoformat()},
            {"id": "c", "user_id": user, "product_key": "k", "source": "amazon.com", "rank": 9,
             "seen_at": (now - timedelta(days=1)).isoformat()},
        ])  # fmt: skip
        week = repo.last_ranks(user, ["k"], (now - timedelta(days=7)).isoformat())
        month = repo.last_ranks(user, ["k"], (now - timedelta(days=30)).isoformat())
        assert week == {("k", "amazon.com"): 12}  # earliest rank inside the week
        assert month == {("k", "amazon.com"): 30}
        assert repo.last_ranks(user, ["k"]) == {("k", "amazon.com"): 9}  # no window: the latest


def test_window_is_sent_and_kept_on_the_run(tmp_path: Path) -> None:
    with build(tmp_path, FakeString(STORES)) as client:
        body = {"source": "simulator", "mode": "trending", "window": "month", "products": SIM_PRODUCTS}
        res = client.post("/api/suggestions/run", json=body)
        client.portal.call(client.app.state.container.suggestions.wait)  # type: ignore[union-attr]
        run = client.get(f"/api/suggestions/{res.json()['id']}").json()
        assert run["status"] == "done" and run["window"] == "month"


def test_an_empty_list_falls_back_to_the_next_list_without_searching(tmp_path: Path) -> None:
    fake = FakeString(STORES)
    fake.empty_urls = {"Best-Sellers"}  # Amazon Best Sellers comes back empty

    import random

    class InOrder(random.Random):  # the "random" store pick takes Amazon's lists in order
        n = 0.0

        def random(self) -> float:
            self.n += 1
            return self.n

    with build(tmp_path, fake, suggestion_sources="amazon.com,alibaba.com") as client:
        client.app.state.container.suggestions.rng = InOrder()
        stock_shelves(client)
        run = run_to_end(client)
        assert run["status"] == "done", run
        trend = [s for s in run["sources"] if s["kind"] == "trend"]
        assert any(s["status"] == "failed" for s in trend)
        for cat in {s["category"] for s in trend}:
            tiles = [s for s in trend if s["category"] == cat]
            assert tiles[0]["list_kind"] == "best_sellers" and tiles[0]["status"] == "failed"
            assert tiles[-1]["status"] == "done" and tiles[-1]["list_kind"] == "movers"
            assert all(t["status"] == "failed" for t in tiles[:-1])
        assert not any(q.startswith(("best sellers", "movers", "hot new")) for q in fake.searches)


def test_random_picks_vary_but_stay_related() -> None:
    import random

    from app.schemas.suggestions import Suggestion
    from app.services.suggestion_scoring import pick_varied

    pool = [
        Suggestion(key=f"k{i}", name=f"item {i}", relation="complement", score=1 - i / 30, category=f"c{i % 5}")
        for i in range(20)
    ] + [Suggestion(key="u", name="unrelated", relation="unrelated", score=0.99, category="x")]
    picks = {tuple(s.key for s in pick_varied(pool, 8, random.Random(seed))) for seed in range(10)}
    assert len(picks) > 1  # runs differ
    for p in picks:
        assert len(p) == 8 and "u" not in p


def test_one_store_failing_does_not_stop_the_run(tmp_path: Path) -> None:
    fake = FakeString(STORES, fail={"target.com": StringError("not allowed", "not_allowed")})
    with build(tmp_path, fake) as client:
        stock_shelves(client)
        run = run_to_end(client)
        assert run["status"] == "done"
        trend = [s for s in run["sources"] if s["kind"] == "trend"]
        for cat in {s["category"] for s in trend}:
            tiles = [s for s in trend if s["category"] == cat]
            assert tiles[-1]["status"] == "done"  # a failed target list fell back to amazon
            assert all(t["source"] == "target.com" and t["error"] for t in tiles[:-1])


def test_run_fails_clearly_with_empty_shelves(tmp_path: Path) -> None:
    with build(tmp_path, FakeString(STORES)) as client:
        run = run_to_end(client)
        assert run["status"] == "failed" and "shelves" in run["error"]


def test_run_needs_a_string_key(tmp_path: Path) -> None:
    with build(tmp_path, None) as client:
        res = client.post("/api/suggestions/run")
        assert res.status_code == 503 and "STRING_API_KEY" in res.json()["detail"]


def test_suggestions_are_pro_only(tmp_path: Path) -> None:
    with build(tmp_path, FakeString(STORES), billing_enforced=True, whop_webhook_secret=SECRET, **PLANS) as client:
        set_tier(client, "home")
        res = client.post("/api/suggestions/run")
        assert res.status_code == 402 and res.json()["required_tier"] == "pro"
        assert client.get("/api/suggestions/profile").status_code == 402
        set_tier(client, "pro")
        assert client.get("/api/suggestions/profile").status_code == 200


# --- store simulator as the shelf source ---------------------------------------

SIM_PRODUCTS = [
    {"name": "Phone Case", "category": "Electronics", "price": 19.99, "stock": 2, "max": 10},
    {"name": "Wireless Earbuds", "category": "Electronics", "price": 49.99, "stock": 6, "max": 6},
    {"name": "Graphic T-Shirt", "category": "Apparel", "price": 12.99, "stock": 10, "max": 12},
    {"name": "Sea Salt Potato Chips", "category": "Grocery", "price": 3.99, "stock": 14, "max": 14},
]


def test_simulator_profile_uses_departments_stock_and_prices(tmp_path: Path) -> None:
    with build(tmp_path, FakeString(STORES)) as client:
        res = client.post(
            "/api/suggestions/profile",
            json={"source": "simulator", "store_name": "Demo Superstore", "products": SIM_PRODUCTS},
        )
        assert res.status_code == 200, res.text
        profile = res.json()["profile"]
        assert profile["source"] == "simulator"
        assert profile["categories"][0]["name"] == "electronics"
        assert profile["fast_movers"] == ["Phone Case"]  # 80% of the shelf gone
        assert profile["price_band"].startswith("mostly $")
        assert profile["summary"].startswith("Demo Superstore")


def test_department_aliases_make_complements() -> None:
    profile = asyncio.run(MockSuggestionLLM().profile({"Graphic T-Shirt": 2, "Phone Case": 3}, {"Graphic T-Shirt": "Apparel", "Phone Case": "Electronics"}))
    rel = asyncio.run(MockSuggestionLLM().relate(profile, ["Fleece hoodie", "MagSafe charger"]))
    assert rel["Fleece hoodie"][0] == "complement" and rel["Fleece hoodie"][1] == ["Graphic T-Shirt"]
    assert rel["MagSafe charger"][0] == "complement"


def test_run_from_the_simulator(tmp_path: Path) -> None:
    with build(tmp_path, FakeString(STORES)) as client:  # no shelves on camera at all
        res = client.post("/api/suggestions/run", json={"source": "simulator", "products": SIM_PRODUCTS})
        assert res.status_code == 202, res.text
        client.portal.call(client.app.state.container.suggestions.wait)  # type: ignore[union-attr]
        run = client.get(f"/api/suggestions/{res.json()['id']}").json()
        assert run["status"] == "done", run
        assert run["profile"]["source"] == "simulator"
        top = run["suggestions"][0]
        assert top["name"].lower() == "magsafe wireless charger"
        assert "Phone Case" in top["pairs_with"]  # the fast mover leads


def test_simulator_run_with_no_products_fails_clearly(tmp_path: Path) -> None:
    with build(tmp_path, FakeString(STORES)) as client:
        res = client.post("/api/suggestions/run", json={"source": "simulator", "products": []})
        client.portal.call(client.app.state.container.suggestions.wait)  # type: ignore[union-attr]
        run = client.get(f"/api/suggestions/{res.json()['id']}").json()
        assert run["status"] == "failed" and "simulator" in run["error"]


# --- buy links ---------------------------------------------------------------------


def test_links_come_from_the_stores_own_search_pages(tmp_path: Path) -> None:
    fake = FakeString(STORES)
    fake.search_results = STORE_PAGES
    with build(tmp_path, fake) as client:
        stock_shelves(client)
        run = run_to_end(client)
        assert run["status"] == "done", run
        top = run["suggestions"][0]
        buy, wholesale = top["buy"], top["wholesale"]
        assert buy["kind"] == "product" and buy["verified"] is True
        assert buy["url"] == "https://www.amazon.com/dp/B0CHARGER" and buy["price"] == 27.5
        assert wholesale["url"] == "https://www.alibaba.com/product-detail/charger_2.html" and wholesale["price"] == 7.0
        assert top["margin"] is not None
        assert any("amazon.com/s?k=" in u for u in fake.extracted)
        assert not any("charger" in q.lower() for q in fake.searches)  # no web search for links
        links = [s for s in run["sources"] if s["kind"] == "link"]
        assert len(links) == len(run["suggestions"])


def test_no_match_on_the_store_page_links_to_its_search_results(tmp_path: Path) -> None:
    fake = FakeString(STORES)
    unrelated = [{"name": "Garden hose 50 ft", "price": 20.0, "url": "/dp/B0HOSE"}]
    fake.search_results = {site: unrelated for site in ("amazon.com", "target.com", "alibaba.com")}
    with build(tmp_path, fake) as client:
        stock_shelves(client)
        run = run_to_end(client)
        top = run["suggestions"][0]
        assert top["buy"]["kind"] == "search" and not top["buy"]["verified"]
        assert top["wholesale"]["kind"] == "search" and top["wholesale"]["source"] == "alibaba.com"
        assert not any("charger" in q.lower() for q in fake.searches)  # no web search for links


def test_a_slow_store_page_gives_up_at_the_link_budget(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import time

    import app.services.suggestion_service as svc

    monkeypatch.setattr(svc, "LINK_BUDGET", 0.3)

    class SlowAlibaba(FakeString):
        async def extract(self, url: str, schema: dict):
            if "alibaba" in url:
                await asyncio.sleep(5)  # 48 s on live String
            return await super().extract(url, schema)

    fake = SlowAlibaba(STORES)
    fake.search_results = STORE_PAGES
    with build(tmp_path, fake) as client:
        started = time.monotonic()
        run = _sim_run(client, "restock")
        assert time.monotonic() - started < 1.5
        (item,) = run["restock"]
        assert item["buy"]["verified"]  # amazon answered in time
        assert item["wholesale"]["kind"] == "search" and item["margin"] is None


def test_junk_product_names_are_skipped() -> None:
    from app.services.suggestion_service import _meaningful

    assert not _meaningful("2 Pack") and not _meaningful("Size 10")
    assert _meaningful("Amazon Echo Pop") and _meaningful("Clear iPhone 16 case")


def test_known_list_addresses_need_no_search() -> None:
    from app.services.suggestion_service import list_url

    assert list_url("amazon.com", "best_sellers", "Electronics") == "https://www.amazon.com/Best-Sellers/zgbs/electronics"
    assert list_url("amazon.com", "movers", "Home & Kitchen") == "https://www.amazon.com/gp/movers-and-shakers/kitchen"
    assert list_url("amazon.com", "new_releases", "Apparel") == "https://www.amazon.com/gp/new-releases/fashion"
    assert list_url("amazon.com", "best_sellers", "mystery") == "https://www.amazon.com/Best-Sellers/zgbs"
    assert list_url("walmart.com", "best_sellers", "Home & Kitchen") is None  # too slow; web search only
    assert list_url("target.com", "best_sellers", "Electronics") is None  # found by web search


def test_store_search_link_when_no_product_page_is_found(tmp_path: Path) -> None:
    fake = FakeString(STORES)
    fake.no_product_pages = {"amazon.com", "target.com", "alibaba.com"}
    with build(tmp_path, fake) as client:
        stock_shelves(client)
        run = run_to_end(client)
        top = run["suggestions"][0]
        assert top["buy"]["kind"] == "search"
        assert top["buy"]["url"].startswith(("https://www.amazon.com/s?k=", "https://www.target.com/s?searchTerm="))
        assert top["wholesale"]["kind"] == "search"


def test_relative_product_links_become_full_urls() -> None:
    from app.services.suggestion_service import to_offer

    o = to_offer({"name": "Hoodie", "url": "/Hanes-Hoodie/dp/B00"}, "amazon.com", NOW, "https://www.amazon.com/gp/bestsellers/fashion")
    assert o is not None and o.url == "https://www.amazon.com/Hanes-Hoodie/dp/B00"


def test_results_stay_varied_across_categories() -> None:
    profile = asyncio.run(
        MockSuggestionLLM().profile({"Graphic T-Shirt": 5, "Phone Case": 5}, {"Graphic T-Shirt": "Apparel", "Phone Case": "Electronics"})
    )
    shirts = [offer(f"Fleece hoodie style {i}", best_sellers_rank=i, rank_category="Fashion", brand=f"B{i}") for i in range(1, 6)]
    charger = offer("MagSafe wireless charger", best_sellers_rank=40, rank_category="Fashion")
    out = score(shirts + [charger], profile=profile)
    assert "MagSafe wireless charger" in [s.name for s in out[:4]]


def test_restock_items_already_in_the_shop(tmp_path: Path) -> None:
    fake = FakeString(STORES)
    fake.search_results = STORE_PAGES
    with build(tmp_path, fake) as client:
        profile = client.post("/api/suggestions/profile", json={"source": "simulator", "products": SIM_PRODUCTS}).json()["profile"]
        assert [r["name"] for r in profile["restock"]] == ["Phone Case"]  # 8 of 10 sold; the rest are full

        res = client.post("/api/suggestions/run", json={"source": "simulator", "products": SIM_PRODUCTS})
        client.portal.call(client.app.state.container.suggestions.wait)  # type: ignore[union-attr]
        run = client.get(f"/api/suggestions/{res.json()['id']}").json()
        assert run["status"] == "done", run
        (item,) = run["restock"]
        assert item["stock"] == 2 and item["max"] == 10
        assert item["buy"]["verified"] and item["buy"]["source"] == "amazon.com"
        assert item["buy"]["url"] == "https://www.amazon.com/dp/B0CASE"
        assert item["wholesale"]["verified"] and item["margin"] == round((19.99 - 1.2) / 19.99, 3)
        assert any(s["category"] == "Restock: Phone Case" for s in run["sources"])


def test_camera_restock_uses_low_inventory_shelves(tmp_path: Path) -> None:
    with build(tmp_path, FakeString(STORES)) as client:
        stock_shelves(client)
        repos = client.app.state.container.repos
        shelf = repos.inventory.list("00000000-0000-4000-8000-000000000001")[0]
        repos.inventory.update(shelf["user_id"], shelf["id"], {"status": "low", "level": 20})
        restock = client.get("/api/suggestions/profile").json()["profile"]["restock"]
        assert restock == [] or restock[0]["name"] == shelf["product"]
        assert restock and restock[0]["stock"] == 20


def _sim_run(client: TestClient, mode: str, products: list | None = None) -> dict:
    body = {"source": "simulator", "mode": mode, "products": SIM_PRODUCTS if products is None else products}
    res = client.post("/api/suggestions/run", json=body)
    assert res.status_code == 202, res.text
    client.portal.call(client.app.state.container.suggestions.wait)  # type: ignore[union-attr]
    return client.get(f"/api/suggestions/{res.json()['id']}").json()


def test_find_restock_only_links_items_selling_out(tmp_path: Path) -> None:
    fake = FakeString(STORES)
    fake.search_results = STORE_PAGES
    with build(tmp_path, fake) as client:
        run = _sim_run(client, "restock")
        assert run["status"] == "done", run
        assert run["mode"] == "restock"
        assert run["suggestions"] == []
        assert [r["name"] for r in run["restock"]] == ["Phone Case"]
        assert run["restock"][0]["buy"]["verified"]
        assert all(s["kind"] == "link" for s in run["sources"])  # no bestseller lists read


def test_find_restock_with_nothing_selling_out_says_so(tmp_path: Path) -> None:
    full = [{**p, "stock": p["max"]} for p in SIM_PRODUCTS]
    with build(tmp_path, FakeString(STORES)) as client:
        run = _sim_run(client, "restock", full)
        assert run["status"] == "failed"
        assert "Nothing is selling out" in run["error"]


def test_find_trending_skips_restock_and_latest_is_per_mode(tmp_path: Path) -> None:
    with build(tmp_path, FakeString(STORES)) as client:
        restock = _sim_run(client, "restock")
        trending = _sim_run(client, "trending")
        assert trending["status"] == "done", trending
        assert trending["restock"] == []
        assert trending["suggestions"][0]["name"].lower() == "magsafe wireless charger"
        assert client.get("/api/suggestions/latest?mode=restock").json()["id"] == restock["id"]
        assert client.get("/api/suggestions/latest?mode=trending").json()["id"] == trending["id"]
        assert client.get("/api/suggestions/latest").json()["id"] == trending["id"]


class SlowString(FakeString):
    """Every String call takes DELAY seconds, to check the steps overlap."""

    DELAY = 0.2

    def __init__(self, *args, visit_error: Exception | None = None, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.visit_error = visit_error

    async def search(self, query: str, limit: int = 10):
        await asyncio.sleep(self.DELAY)
        return await super().search(query, limit)

    async def visit(self, url: str, on_watch):
        await asyncio.sleep(self.DELAY)
        if self.visit_error:
            raise self.visit_error
        return await super().visit(url, on_watch)

    async def extract(self, url: str, schema: dict):
        await asyncio.sleep(self.DELAY)
        return await super().extract(url, schema)


STORE_PAGES = {
    "amazon.com": [
        {"name": "Spigen Phone Case Clear", "price": 9.99, "url": "/dp/B0CASE"},
        {"name": "Anker MagSafe Wireless Charger 15W", "price": 27.5, "url": "/dp/B0CHARGER"},
        {"name": "Spigen Clear iPhone 16 Case", "price": 15.99, "url": "/dp/B0CLEAR"},
    ],
    "alibaba.com": [
        {"name": "Phone case wholesale TPU", "price": 1.2, "url": "https://www.alibaba.com/product-detail/case_1.html"},
        {"name": "MagSafe wireless charger OEM", "price": 7.0, "url": "https://www.alibaba.com/product-detail/charger_2.html"},
        {"name": "Clear iPhone 16 case TPU shockproof", "price": 0.9, "url": "https://www.alibaba.com/product-detail/clear_3.html"},
    ],
}


def test_buy_and_wholesale_lookups_overlap(tmp_path: Path) -> None:
    import time

    fake = SlowString(STORES)
    fake.search_results = STORE_PAGES
    with build(tmp_path, fake) as client:
        started = time.monotonic()
        run = _sim_run(client, "restock")
        took = time.monotonic() - started
        assert run["status"] == "done", run
        (item,) = run["restock"]
        assert item["buy"]["verified"] and item["wholesale"]["verified"]
        # Buy and Wholesale are one store-page read each, side by side (~0.2 s).
        assert took < 0.5, took


def test_a_run_is_fast_at_the_measured_string_speeds(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Replays the live String timings measured on 12-13, scaled down 10x: web
    search ~14 s, page read ~3-10 s, Alibaba search pages up to 48 s, browsers
    on slow pages ~50 s, and an empty Movers & Shakers list. That run took 180 s."""
    import time

    import app.services.suggestion_service as svc

    monkeypatch.setattr(svc, "LINK_BUDGET", 1.5)
    monkeypatch.setattr(svc, "VISIT_GRACE", 0.2)

    class Measured(FakeString):
        async def search(self, query: str, limit: int = 10):
            await asyncio.sleep(1.4)
            return await super().search(query, limit)

        async def extract(self, url: str, schema: dict):
            await asyncio.sleep(4.8 if "alibaba" in url else 1.0)
            return await super().extract(url, schema)

        async def visit(self, url: str, on_watch):
            await asyncio.sleep(5.0)
            return await super().visit(url, on_watch)

    fake = Measured(STORES)
    fake.search_results = STORE_PAGES
    fake.empty_urls = {"movers-and-shakers"}
    with build(tmp_path, fake, suggestion_sources="amazon.com,walmart.com,alibaba.com") as client:
        started = time.monotonic()
        run = _sim_run(client, "trending")
        took = time.monotonic() - started
        assert run["status"] == "done", run
        assert fake.searches == []
        assert took < 4.0, took  # under 40 s live


def test_a_failed_browser_visit_does_not_lose_the_extracted_data(tmp_path: Path) -> None:
    with build(tmp_path, SlowString(STORES, visit_error=RuntimeError("browser crashed"))) as client:
        run = _sim_run(client, "trending")
        assert run["status"] == "done", run
        assert run["suggestions"][0]["name"].lower() == "magsafe wireless charger"


def test_the_store_lists_own_product_link_is_the_buy_link(tmp_path: Path) -> None:
    listed = {
        "amazon.com": [{**STORES["amazon.com"][0], "url": "/dp/B0CHARGER"}],
        "target.com": [{**STORES["target.com"][0], "url": "https://www.target.com/p/charger/-/A-1"}],
        "alibaba.com": STORES["alibaba.com"],
    }
    fake = FakeString(listed)
    with build(tmp_path, fake) as client:
        stock_shelves(client)
        run = run_to_end(client)
        assert run["status"] == "done", run
        top = run["suggestions"][0]
        assert top["buy"]["url"] in ("https://www.amazon.com/dp/B0CHARGER", "https://www.target.com/p/charger/-/A-1")
        assert top["buy"]["kind"] == "product" and top["buy"]["verified"]
        assert top["wholesale"]["source"] == "alibaba.com"
        # No web search for the Buy link: only list searches and the wholesale one.
        assert not any(q.endswith(("site:amazon.com", "site:target.com")) and "charger" in q.lower() for q in fake.searches)


def test_live_browsers_show_while_pages_are_read(tmp_path: Path) -> None:
    """A browser that opens while the page is being read shows in the tile; one
    that would only open after the data is in is skipped."""

    class SlowRead(FakeString):
        async def extract(self, url: str, schema: dict):
            await asyncio.sleep(0.3)
            return await super().extract(url, schema)

    fake = SlowRead(STORES)
    fake.search_results = STORE_PAGES
    with build(tmp_path, fake) as client:
        stock_shelves(client)
        run = run_to_end(client)
        assert run["status"] == "done", run
        assert all(s["watch_url"] for s in run["sources"])


def test_category_comes_from_the_name_not_the_marketing_tail() -> None:
    sweatshirt = "Carhartt Men's Paxton Logo Graphic Sweatshirt 107831 | Limited Edition Logo, Durable Water Repellent"
    assert category_of(sweatshirt) == "clothing"
    assert category_of("Vertuo Variety Pack | Mixed Roast Coffee Capsules") == "grocery"  # only the tail says
    assert category_of("coffee mug") == "kitchen"
