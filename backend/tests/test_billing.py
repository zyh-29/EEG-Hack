"""Membership tiers: limits per plan, Whop checkout, webhook sync."""

from __future__ import annotations

import json
import time
from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.factory import create_app
from app.services.whop_client import WhopClient, sign_webhook, verify_webhook
from app.core.errors import WebhookVerificationError
from tests.conftest import make_settings
from tests.test_watch import ScriptedVision, det

SECRET = "ws_test_secret"
PLANS = {
    "whop_plan_home_monthly": "plan_home_m",
    "whop_plan_home_yearly": "plan_home_y",
    "whop_plan_pro_monthly": "plan_pro_m",
}


def build(tmp_path: Path, **overrides) -> tuple[TestClient, ScriptedVision]:
    settings = make_settings(
        tmp_path, billing_enforced=True, whop_webhook_secret=SECRET, **{**PLANS, **overrides}
    )
    app = create_app(settings)
    vision = ScriptedVision()
    container = app.state.container
    container.vision = vision
    container.watch.vision = vision
    return TestClient(app), vision


@pytest.fixture
def env(tmp_path: Path) -> Iterator[tuple[TestClient, ScriptedVision]]:
    client, vision = build(tmp_path)
    with client:
        yield client, vision


def set_tier(client: TestClient, tier: str) -> dict:
    res = client.post("/api/billing/dev-tier", json={"tier": tier})
    assert res.status_code == 200, res.text
    return res.json()


def frame(client: TestClient, image: bytes, device: str = "cam-1", kind: str = "browser"):
    return client.post(
        "/api/watch/frame",
        files={"image": ("f.jpg", image, "image/jpeg")},
        data={"device_id": device, "camera_kind": kind},
    )


def ask(client: TestClient):
    return client.post("/api/search", json={"query": "where is my wallet"})


def user_id(client: TestClient) -> str:
    return str(client.app.state.settings.dev_user_id)


def webhook(client: TestClient, event: dict, msg_id: str = "msg_1", secret: str = SECRET):
    body = json.dumps(event).encode()
    ts = str(int(time.time()))
    sig = sign_webhook(secret, msg_id, ts, body)
    return client.post(
        "/api/billing/webhook",
        content=body,
        headers={"webhook-id": msg_id, "webhook-timestamp": ts, "webhook-signature": f"v1,{sig}",
                 "content-type": "application/json"},
    )


def membership(status: str = "active", plan: str = "plan_home_m", user: str | None = None, **extra) -> dict:
    return {
        "id": "mem_123",
        "status": status,
        "variant_id": plan,
        "user_id": "user_abc",
        "metadata": {"recall_user_id": user} if user else {},
        "current_period_end": "2027-01-12T00:00:00Z",
        "manage_url": "https://whop.com/@me/settings/memberships/mem_123",
        **extra,
    }


# --- plans -------------------------------------------------------------------
def test_plans_list_three_tiers_with_prices(env) -> None:
    client, _ = env
    plans = client.get("/api/billing/plans").json()
    assert [p["id"] for p in plans] == ["free", "home", "pro"]
    free, home, pro = plans
    assert free["max_objects"] == 3 and free["questions_per_day"] == 2 and free["questions_per_week"] == 7
    assert home["max_objects"] == 10 and home["max_cameras"] == 3 and home["price_monthly"] == "$4.99"
    assert home["price_yearly"] == "$49" and home["purchasable"] == ["monthly", "yearly"]
    assert pro["max_objects"] is None and pro["questions_per_day"] is None and pro["purchasable"] == ["monthly"]
    assert [p["history_days"] for p in plans] == [3, 3, 7]
    assert "theft_check" in pro["features"] and "theft_check" not in home["features"]
    assert "room_3d" in home["features"] and "room_3d" not in free["features"]


def test_new_user_is_free(env) -> None:
    client, _ = env
    me = client.get("/api/billing/me").json()
    assert me["plan"]["id"] == "free" and me["membership"] is None
    assert me["questions"] == {"today": 0, "this_week": 0, "day_limit": 2, "week_limit": 7, "next_reset": None}


# --- questions ------------------------------------------------------------------
def test_free_plan_allows_two_questions_a_day(env) -> None:
    client, _ = env
    assert ask(client).status_code == 200
    assert ask(client).status_code == 200
    blocked = ask(client)
    assert blocked.status_code == 402
    assert blocked.json()["error"] == "upgrade_required" and blocked.json()["required_tier"] == "home"
    me = client.get("/api/billing/me").json()
    assert me["questions"]["today"] == 2 and me["questions"]["next_reset"]


def test_pro_has_unlimited_questions(env) -> None:
    client, _ = env
    set_tier(client, "pro")
    for _ in range(10):
        assert ask(client).status_code == 200


# --- objects -----------------------------------------------------------------------
def test_free_tracks_only_hand_picked_objects(env, make_image) -> None:
    client, vision = env
    vision.detections = [det("wallet", 0.1, 0.6), det("laptop", 0.5, 0.3)]
    first = frame(client, make_image(box=(20, 140))).json()
    assert first["changes"] == [] and "No objects picked" in first["message"]

    client.put("/api/watchlist/wallet")
    client.delete("/api/watch/state?device_id=cam-1")
    res = frame(client, make_image(box=(20, 140))).json()
    assert {c["object_name"] for c in res["changes"]} == {"wallet"}


def test_free_watchlist_is_capped_at_three(env) -> None:
    client, _ = env
    for name in ("wallet", "keys", "phone"):
        assert client.put(f"/api/watchlist/{name}").status_code == 200
    over = client.put("/api/watchlist/laptop")
    assert over.status_code == 402 and over.json()["required_tier"] == "home"
    wl = client.get("/api/watchlist").json()
    assert wl["names"] == ["wallet", "keys", "phone"] and wl["limit"] == 3 and wl["manual"] is True


def test_home_auto_detects_up_to_the_limit(tmp_path, make_image) -> None:
    client, vision = build(tmp_path, tier_home_max_objects=2)
    with client:
        set_tier(client, "home")
        vision.detections = [det("wallet", 0.1, 0.6, 0.9), det("laptop", 0.5, 0.3, 0.8), det("mug", 0.7, 0.7, 0.7)]
        res = frame(client, make_image(box=(20, 140))).json()
        assert len(res["changes"]) == 2  # no hand-picking, but capped at 2 distinct objects


# --- cameras and features ---------------------------------------------------------------
def test_free_allows_one_camera_and_no_station(env, make_image) -> None:
    client, _ = env
    assert frame(client, make_image(), "cam-1").status_code == 200
    second = frame(client, make_image(), "cam-2")
    assert second.status_code == 402 and "1 camera" in second.json()["detail"]
    station = frame(client, make_image(), "cam-1", kind="station")
    assert station.status_code == 402 and station.json()["required_tier"] == "home"


def test_home_allows_station_but_not_ip_cameras(env, make_image) -> None:
    client, _ = env
    set_tier(client, "home")
    assert frame(client, make_image(), "phone", kind="station").status_code == 200
    rtsp = frame(client, make_image(), "cctv", kind="stream")
    assert rtsp.status_code == 402 and rtsp.json()["required_tier"] == "pro"


def test_feature_gates(env) -> None:
    client, _ = env
    assert client.get("/api/features/room-3d").status_code == 402
    assert client.put("/api/alerts/rules/wallet").status_code == 402
    assert client.get("/api/alerts/events").json()["rules"] == []
    set_tier(client, "home")
    assert client.get("/api/features/room-3d").json()["status"] == "coming_soon"
    assert client.put("/api/alerts/rules/wallet").status_code == 204
    assert client.get("/api/features/theft-check").json()["required_tier"] == "pro"
    assert client.get("/api/export").status_code == 402
    set_tier(client, "pro")
    assert client.get("/api/features/theft-check").status_code == 200
    exported = client.get("/api/export")
    assert exported.status_code == 200 and "objects" in exported.json()


def test_dev_override_is_off_in_production(tmp_path) -> None:
    client, _ = build(tmp_path, app_env="production")
    with client:
        assert client.app.state.container.billing.dev_override_allowed() is False


# --- Whop webhooks --------------------------------------------------------------------------
def test_webhook_activates_and_deactivates_membership(env) -> None:
    client, _ = env
    uid = user_id(client)
    res = webhook(client, {"type": "membership.activated", "data": membership(user=uid)})
    assert res.status_code == 200 and res.json()["result"] == "membership active"
    me = client.get("/api/billing/me").json()
    assert me["plan"]["id"] == "home" and me["membership"]["source"] == "whop"
    assert me["membership"]["manage_url"].endswith("mem_123")

    # Later updates carry no metadata; the stored membership keeps the user link.
    webhook(client, {"type": "membership.updated", "data": membership(status="expired")}, msg_id="msg_2")
    assert client.get("/api/billing/me").json()["plan"]["id"] == "free"


def test_upgrade_keeps_highest_tier(env) -> None:
    client, _ = env
    uid = user_id(client)
    webhook(client, {"type": "membership.activated", "data": membership(user=uid)})
    webhook(client, {"type": "membership.activated",
                     "data": membership(user=uid, plan="plan_pro_m", id="mem_456")}, msg_id="msg_2")
    assert client.get("/api/billing/me").json()["plan"]["id"] == "pro"


def test_webhook_rejects_bad_signature_and_duplicates(env) -> None:
    client, _ = env
    uid = user_id(client)
    assert webhook(client, {"type": "membership.activated", "data": membership(user=uid)},
                   secret="ws_wrong").status_code == 401
    assert client.get("/api/billing/me").json()["plan"]["id"] == "free"
    event = {"type": "membership.activated", "data": membership(user=uid)}
    assert webhook(client, event, msg_id="dup").json()["result"] == "membership active"
    assert webhook(client, event, msg_id="dup").json()["result"] == "duplicate"


def test_webhook_ignores_unknown_plans(env) -> None:
    client, _ = env
    res = webhook(client, {"type": "membership.activated", "data": membership(user=user_id(client), plan="plan_other")})
    assert res.json()["result"] == "ignored"


def test_verify_webhook_rejects_old_timestamps() -> None:
    body = b"{}"
    old = str(int(time.time()) - 3600)
    headers = {"webhook-id": "m", "webhook-timestamp": old, "webhook-signature": "v1," + sign_webhook(SECRET, "m", old, body)}
    with pytest.raises(WebhookVerificationError):
        verify_webhook(SECRET, headers, body)


# --- Whop API calls (mocked transport) -----------------------------------------------------------
def test_checkout_creates_whop_checkout_tagged_with_user(tmp_path) -> None:
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer sk_test"
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"id": "ch_1", "purchase_url": "https://whop.com/checkout/ch_1/"})

    client, _ = build(tmp_path, whop_api_key="sk_test")
    with client:
        container = client.app.state.container
        container.billing.whop = WhopClient(container.settings, transport=httpx.MockTransport(handler))
        res = client.post("/api/billing/checkout", json={"tier": "home", "period": "yearly"})
        assert res.status_code == 200 and res.json()["url"] == "https://whop.com/checkout/ch_1/"
        assert seen[0]["variant_id"] == "plan_home_y"
        assert seen[0]["metadata"] == {"recall_user_id": user_id(client), "recall_tier": "home"}
        assert seen[0]["redirect_url"].endswith("/plan?checkout=done")
        # Pro yearly has no plan configured
        assert client.post("/api/billing/checkout", json={"tier": "pro", "period": "yearly"}).status_code == 404


def test_checkout_drops_rejected_optional_fields(tmp_path) -> None:
    bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        bodies.append(body)
        if "redirect_url" in body:
            return httpx.Response(400, json={"error": {"message": "redirect_url must be https"}})
        return httpx.Response(200, json={"id": "ch_2", "purchase_url": "/checkout/ch_2/"})

    client, _ = build(tmp_path, whop_api_key="sk_test", whop_company_id="biz_1",
                      whop_api_base="https://sandbox-api.whop.com/api/v1")
    with client:
        container = client.app.state.container
        container.billing.whop = WhopClient(container.settings, transport=httpx.MockTransport(handler))
        res = client.post("/api/billing/checkout", json={"tier": "pro"})
        assert res.json()["url"] == "https://sandbox.whop.com/checkout/ch_2/"
        final = bodies[-1]
        assert final["variant_id"] == "plan_pro_m" and final["account_id"] == "biz_1"
        assert "redirect_url" not in final and final["metadata"]["recall_tier"] == "pro"
        assert all("plan_id" not in b for b in bodies)


def test_checkout_reports_first_whop_error(tmp_path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": {"message": f"bad {len(request.content)}"}})

    client, _ = build(tmp_path, whop_api_key="sk_test", whop_company_id="biz_1")
    with client:
        container = client.app.state.container
        container.billing.whop = WhopClient(container.settings, transport=httpx.MockTransport(handler))
        res = client.post("/api/billing/checkout", json={"tier": "pro"})
        assert res.status_code == 502 and "Whop checkout failed (400: bad" in res.json()["detail"]


def test_sync_pulls_membership_from_whop(tmp_path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/memberships/mem_123")
        return httpx.Response(200, json=membership(plan="plan_pro_m", user=uid))

    client, _ = build(tmp_path, whop_api_key="sk_test")
    with client:
        uid = user_id(client)
        container = client.app.state.container
        container.billing.whop = WhopClient(container.settings, transport=httpx.MockTransport(handler))
        res = client.post("/api/billing/sync", json={"membership_id": "mem_123"})
        assert res.status_code == 200 and res.json()["plan"]["id"] == "pro"


def test_checkout_without_whop_key_says_so(env) -> None:
    client, _ = env
    res = client.post("/api/billing/checkout", json={"tier": "home"})
    assert res.status_code == 503 and "WHOP_API_KEY" in res.json()["detail"]


def test_history_length_follows_plan(env, monkeypatch) -> None:
    from datetime import UTC, datetime

    from app.factory import prune_once

    client, _ = env
    container = client.app.state.container
    cutoffs: dict[str, datetime] = {}
    uid = user_id(client)

    def days() -> int:
        cutoffs.clear()
        prune_once(container, container.settings)
        return round((datetime.now(UTC) - cutoffs[uid]).total_seconds() / 86400)

    monkeypatch.setattr(container.memory, "prune_watch_frames", lambda u, c: cutoffs.__setitem__(u, c) or 0)
    assert days() == 3
    set_tier(client, "pro")
    assert days() == 7
