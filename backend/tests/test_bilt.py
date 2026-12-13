"""Bilt: free plans for Bilt Cardholders (Member MCP) and Restock with Bilt Checkout."""

from __future__ import annotations

import json
import time
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.factory import create_app
from app.repositories.base import to_iso
from app.services import restock
from app.services.bilt_checkout import BiltCheckoutClient
from app.services.bilt_mcp import BiltMcpClient, card_evidence, is_read_only, pick_tool
from app.core.errors import BiltError
from tests.conftest import make_settings

NOW = datetime(2026, 12, 13, 12, 0, tzinfo=UTC)
TOOLS = [
    {"name": "get_points_balance", "description": "Points balance and status tier"},
    {"name": "get_bilt_card_account", "description": "Bilt Card balance and statements"},
    {"name": "freeze_bilt_card", "description": "Lock the card"},
    {"name": "get_lease", "description": "Lease and unit"},
    {"name": "get_offers", "description": "Perks"},
]


# --- restock math -----------------------------------------------------------------------------
def hours(*hs: float) -> list[datetime]:
    return [NOW - timedelta(hours=h) for h in hs]


def est(sightings: list[datetime], item: str = "milk") -> dict:
    return restock.estimate(restock.BY_ID[item], sightings, NOW, lead_days=2, gone_hours=12)


def test_never_seen_is_unknown() -> None:
    assert est([])["status"] == "unknown"


def test_new_pack_uses_typical_lifetime() -> None:
    # Milk lasts ~5 days by default; a pack first seen 1 day ago has ~4 left.
    r = est(hours(24, 12, 1))
    assert r["status"] == "ok" and 3.9 < r["days_left"] < 4.1 and r["packs_used"] == 0


def test_lifetime_is_average_of_finished_packs() -> None:
    # Pack 1: seen every 8 h from 10 days ago to 7 days ago (3 days), gone, then pack 2 from 2 days ago.
    sightings = hours(*range(240, 167, -8)) + hours(48, 40, 32, 24, 16, 8, 2)
    r = est(sightings)
    assert r["packs_used"] == 1 and r["lifetime_days"] == 3.0
    assert r["status"] == "low" and 0.9 < r["days_left"] < 1.1  # 3 - 2 = 1 day left


def test_gone_means_out() -> None:
    r = est(hours(100, 90, 80))  # last seen 80 h ago, more than 12 h: used up
    assert r["status"] == "out" and r["days_left"] == 0


def test_line_items_are_cents_usd() -> None:
    items = restock.line_items([(restock.BY_ID["eggs"], 2)])
    assert items == [{
        "integratorSkuId": "recall_restock_eggs", "title": "Eggs (dozen)", "lineItemType": "PRODUCT",
        "quantity": 2, "unitPriceCents": 399, "amountCents": 798, "currency": "USD",
    }]


# --- MCP helpers ------------------------------------------------------------------------------
def test_mutating_tools_are_never_read_only() -> None:
    assert not is_read_only("freeze_bilt_card")
    assert not is_read_only("make_reservation")
    assert is_read_only("get_bilt_card_account") and is_read_only("get_offers")


def test_pick_tool_skips_mutating_and_honours_pin() -> None:
    assert pick_tool(TOOLS, ("card", "account"), ("card",)) == "get_bilt_card_account"
    assert pick_tool(TOOLS, ("card",), pinned="freeze_bilt_card") is None
    assert pick_tool(TOOLS, ("points",)) == "get_points_balance"


def test_card_evidence() -> None:
    yes = {"content": [{"type": "text", "text": "Bilt Mastercard ending 1234, balance $12.00"}]}
    no = {"content": [{"type": "text", "text": "This member has no Bilt Card."}]}
    err = {"isError": True, "content": [{"type": "text", "text": "upstream timeout"}]}
    assert card_evidence(yes)[0] is True
    assert card_evidence(no)[0] is False
    assert card_evidence(err)[0] is None


def test_mcp_client_speaks_streamable_http() -> None:
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        seen.append({"method": body.get("method"), "session": request.headers.get("mcp-session-id")})
        if body.get("method") == "initialize":
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "result": {}}, headers={"mcp-session-id": "s1"})
        if "id" not in body:
            return httpx.Response(202)
        if body["method"] == "tools/list":
            sse = f"event: message\ndata: {json.dumps({'jsonrpc': '2.0', 'id': body['id'], 'result': {'tools': TOOLS}})}\n\n"
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "result": {"content": [{"type": "text", "text": "ok"}]}})

    import asyncio

    client = BiltMcpClient(make_settings(Path("/tmp")), transport=httpx.MockTransport(handler))
    tools = asyncio.run(client.list_tools("tok"))
    assert [t["name"] for t in tools][:2] == ["get_points_balance", "get_bilt_card_account"]
    assert seen[0] == {"method": "initialize", "session": None}
    assert seen[-1] == {"method": "tools/list", "session": "s1"}
    with pytest.raises(BiltError):
        asyncio.run(client.call_tool("tok", "freeze_bilt_card"))


# --- the app ----------------------------------------------------------------------------------
class FakeMcp:
    def __init__(self, card_text: str = "Bilt Mastercard ending 1234") -> None:
        self.card_text = card_text
        self.calls: list[str] = []

    async def list_tools(self, token: str) -> list[dict]:
        return TOOLS

    async def call_tool(self, token: str, name: str, arguments: Any = None) -> dict:
        assert is_read_only(name)
        self.calls.append(name)
        text = self.card_text if "card" in name else f"{name} result"
        return {"content": [{"type": "text", "text": text}]}

    async def exchange_code(self, code: str, verifier: str) -> dict:
        return {"access_token": "a", "refresh_token": "r", "access_expires_at": time.time() + 900,
                "refresh_expires_at": time.time() + 86400}


def build(tmp_path: Path, mcp: FakeMcp | None = None, **overrides) -> TestClient:
    settings = make_settings(tmp_path, billing_enforced=True, free_tier_enabled=False, trial_days=0, **overrides)
    app = create_app(settings)
    app.state.container.bilt.mcp = mcp or FakeMcp()
    return TestClient(app)


def sign_in(client: TestClient) -> str:
    bilt = client.app.state.container.bilt
    user = str(client.app.state.container.settings.dev_user_id)
    bilt.store.update(user, tokens={"access_token": "a", "refresh_token": "r",
                                    "access_expires_at": time.time() + 900, "refresh_expires_at": time.time() + 86400})
    return user


@pytest.fixture
def app_client(tmp_path: Path) -> Iterator[TestClient]:
    with build(tmp_path) as c:
        yield c


def test_locked_user_can_still_reach_bilt(app_client: TestClient) -> None:
    assert app_client.get("/api/billing/me").json()["state"] == "locked"
    assert app_client.get("/api/stats").status_code == 402
    res = app_client.get("/api/bilt/status")
    assert res.status_code == 200 and res.json()["connected"] is False


def test_card_check_unlocks_business_for_30_days(app_client: TestClient) -> None:
    sign_in(app_client)
    status = app_client.post("/api/bilt/check-card").json()
    assert status["card"]["has_card"] is True and status["card"]["tool"] == "get_bilt_card_account"
    assert status["free_source"] == "bilt_card"
    until = datetime.fromisoformat(status["free_until"].replace("Z", "+00:00"))
    assert timedelta(days=29) < until - datetime.now(UTC) <= timedelta(days=30)
    me = app_client.get("/api/billing/me").json()
    assert me["state"] == "active" and me["plan"]["id"] == "pro" and me["membership"]["source"] == "bilt"
    assert app_client.get("/api/stats").status_code == 200


def test_no_card_stays_locked(tmp_path: Path) -> None:
    with build(tmp_path, FakeMcp("This member has no Bilt Card.")) as c:
        sign_in(c)
        status = c.post("/api/bilt/check-card").json()
        assert status["card"]["has_card"] is False and status["free_until"] is None
        assert c.get("/api/billing/me").json()["state"] == "locked"


def test_unlock_runs_out_after_the_grace_window(app_client: TestClient) -> None:
    container = app_client.app.state.container
    user = str(container.settings.dev_user_id)
    container.repos.billing.upsert_membership({
        "membership_id": f"bilt:{user}", "user_id": user, "tier": "pro", "status": "active",
        "plan_id": "bilt_card", "current_period_end": to_iso(datetime.now(UTC) - timedelta(minutes=1)),
    })
    container.billing._forget(user)
    assert app_client.get("/api/billing/me").json()["state"] == "locked"


def test_demo_switch(app_client: TestClient) -> None:
    status = app_client.post("/api/bilt/demo-cardholder", json={"on": True}).json()
    assert status["free_source"] == "bilt_demo" and status["card"]["demo"] is True
    assert app_client.get("/api/billing/me").json()["state"] == "active"
    status = app_client.post("/api/bilt/demo-cardholder", json={"on": False}).json()
    assert status["free_until"] is None
    assert app_client.get("/api/billing/me").json()["state"] == "locked"


def test_demo_switch_off_in_production(tmp_path: Path) -> None:
    with build(tmp_path, billing_dev_override=False) as c:
        assert c.post("/api/bilt/demo-cardholder", json={"on": True}).status_code == 503


def test_member_info_reads_only(app_client: TestClient) -> None:
    sign_in(app_client)
    status = app_client.post("/api/bilt/member").json()
    assert set(status["member"]) >= {"points", "home", "offers"}
    assert "freeze_bilt_card" not in app_client.app.state.container.bilt.mcp.calls


# --- Restock checkout ---------------------------------------------------------------------------
def checkout_transport(log: list[httpx.Request], status: str = "COMPLETED") -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        log.append(request)
        if request.url.path.endswith("/token"):
            return httpx.Response(200, json={"access_token": "partner", "expires_in": 900})
        if request.method == "POST":
            body = json.loads(request.content)
            return httpx.Response(200, json={"data": {
                "sessionId": "sess_1", "status": "OPEN", "orderId": body["orderId"],
                "launchCode": "lc_abc", "amounts": {"subtotalCents": 1, "currency": "USD"},
            }})
        return httpx.Response(200, json={"data": {"sessionId": "sess_1", "status": status, "checkoutPaymentId": "pay_1"}})

    return httpx.MockTransport(handler)


def test_restock_checkout_flow(tmp_path: Path) -> None:
    log: list[httpx.Request] = []
    with build(tmp_path, bilt_checkout_client_id="cid", bilt_checkout_client_secret="sec") as c:
        c.post("/api/bilt/demo-cardholder", json={"on": True})  # unlock the app
        container = c.app.state.container
        container.bilt.checkout = BiltCheckoutClient(container.settings, transport=checkout_transport(log))

        items = c.post("/api/restock/running-low", json={"item": "coffee", "low": True}).json()["items"]
        assert next(i for i in items if i["id"] == "coffee")["in_cart"] is True

        res = c.post("/api/restock/checkout", json={"items": [{"id": "coffee", "quantity": 2}, {"id": "eggs"}]})
        assert res.status_code == 200, res.text
        order = res.json()
        assert order["url"] == "https://staging.biltrewards.com/checkout/sess_1#launchCode=lc_abc"
        assert order["total_cents"] == 999 * 2 + 399

        create = next(r for r in log if r.method == "POST" and "checkout-sessions" in r.url.path)
        body = json.loads(create.content)
        assert create.headers["Idempotency-Key"] == body["orderId"]
        assert create.headers["Authorization"] == "Bearer partner"
        assert {li["integratorSkuId"] for li in body["lineItems"]} == {"recall_restock_coffee", "recall_restock_eggs"}
        assert body["redirectOverrides"]["paymentSuccess"].endswith("/restock?checkout=success")

        done = c.get("/api/restock/orders/sess_1").json()
        assert done["status"] == "COMPLETED"
        items = c.get("/api/restock").json()["items"]
        assert next(i for i in items if i["id"] == "coffee")["running_low"] is False


def test_restock_checkout_needs_config(app_client: TestClient) -> None:
    app_client.post("/api/bilt/demo-cardholder", json={"on": True})
    res = app_client.post("/api/restock/checkout", json={"items": [{"id": "milk"}]})
    assert res.status_code == 503 and "BILT_CHECKOUT_CLIENT_ID" in res.json()["detail"]
