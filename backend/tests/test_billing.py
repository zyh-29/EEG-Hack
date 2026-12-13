"""Membership: 3-day free trial, then Free, Home or Business (monthly) via Whop."""

from __future__ import annotations

import json
import time
from datetime import UTC, datetime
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
PLANS = {"whop_plan_home_monthly": "plan_home_m", "whop_plan_pro_monthly": "plan_pro_m"}


def build(tmp_path: Path, **overrides) -> tuple[TestClient, ScriptedVision]:
    settings = make_settings(
        tmp_path, **{"billing_enforced": True, "whop_webhook_secret": SECRET, **PLANS, **overrides}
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


# --- plans and trial -----------------------------------------------------------
def test_free_plan_and_two_monthly_plans(env) -> None:
    client, _ = env
    plans = client.get("/api/billing/plans").json()
    assert [p["id"] for p in plans] == ["free", "home", "pro"]
    free, home, pro = plans
    assert free["price_monthly"] == "$0" and not free["purchasable"]
    assert set(free["features"]) < set(home["features"])
    assert not {"semantic_search", "my_items", "alerts", "room_3d", "export"} & set(free["features"])
    assert home["price_monthly"] == "$9.99" and pro["price_monthly"] == "$49.99"
    assert home["purchasable"] and pro["purchasable"]
    assert "theft_check" not in home["features"] and "guide_me" not in home["features"]
    assert {"theft_check", "guide_me", "room_3d", "my_items"} <= set(pro["features"])
    assert "room_3d" in home["features"] and "export" in home["features"]


def test_new_account_gets_three_day_pro_trial(env) -> None:
    client, _ = env
    me = client.get("/api/billing/me").json()
    assert me["state"] == "trial" and me["plan"]["id"] == "trial" and me["membership"] is None
    assert me["trial_days"] == 3
    left = (datetime.fromisoformat(me["trial_ends_at"]) - datetime.now(UTC)).total_seconds() / 86400
    assert 2.99 < left <= 3
    # Business features during the trial, no limits
    assert client.get("/api/features/theft-check").status_code == 200
    assert client.get("/api/features/guide-me").status_code == 200
    for _ in range(12):
        assert ask(client).status_code == 200


def test_trial_ends_on_the_free_plan(env, make_image) -> None:
    client, vision = env
    set_tier(client, "locked")  # end the trial now
    me = client.get("/api/billing/me").json()
    assert me["state"] == "free" and me["plan"]["id"] == "free" and me["plan"]["price_monthly"] == "$0"
    # The core loop still works: cameras in, ask where things are, see the history
    vision.detections = [det("wallet", 0.5, 0.5)]
    assert frame(client, make_image(), kind="station").status_code == 200
    assert client.get("/api/memories").status_code == 200
    assert ask(client).status_code == 200
    # Everything else asks for a paid plan, naming the cheapest one that has it
    for path in ("/api/features/room-3d", "/api/export"):
        res = client.get(path)
        assert res.status_code == 402 and res.json()["error"] == "upgrade_required", path
        assert res.json()["required_tier"] == "home"
    assert client.put("/api/alerts/rules/wallet").status_code == 402
    assert client.get("/api/features/theft-check").json()["required_tier"] == "pro"
    # Free is offered on the plan page next to the paid plans
    assert [p["id"] for p in client.get("/api/billing/plans").json()] == ["free", "home", "pro"]


def test_app_locks_when_trial_ends_without_free_plan(tmp_path, make_image) -> None:
    client, _ = build(tmp_path, free_tier_enabled=False)
    with client:
        _locked_checks(client, make_image)


def _locked_checks(client, make_image) -> None:
    set_tier(client, "locked")
    blocked = client.get("/api/memories")
    assert blocked.status_code == 402 and blocked.json()["error"] == "plan_required"
    assert ask(client).status_code == 402
    assert frame(client, make_image()).status_code == 402
    # Picking a plan, the account and health still work
    me = client.get("/api/billing/me").json()
    assert me["state"] == "locked" and me["plan"] is None
    assert [p["id"] for p in client.get("/api/billing/plans").json()] == ["home", "pro"]
    assert client.get("/api/health").status_code == 200


def test_home_has_everything_but_theft_and_guide(env, make_image) -> None:
    client, _ = env
    set_tier(client, "home")
    assert client.get("/api/billing/me").json()["state"] == "active"
    assert client.get("/api/features/room-3d").status_code == 200
    assert client.put("/api/alerts/rules/wallet").status_code == 204
    assert client.get("/api/export").status_code == 200
    for device in ("a", "b", "c", "d", "e"):
        assert frame(client, make_image(), device, kind="station").status_code == 200
    theft = client.get("/api/features/theft-check")
    assert theft.status_code == 402 and theft.json()["required_tier"] == "pro"
    assert client.get("/api/features/guide-me").json()["required_tier"] == "pro"


def test_pro_unlocks_theft_and_guide(env) -> None:
    client, _ = env
    set_tier(client, "locked")
    set_tier(client, "pro")
    assert client.get("/api/memories").status_code == 200
    assert client.get("/api/features/theft-check").status_code == 200
    assert client.get("/api/features/guide-me").status_code == 200


def test_trial_length_is_configurable(tmp_path) -> None:
    client, _ = build(tmp_path, trial_days=0)
    with client:
        assert client.get("/api/billing/me").json()["state"] == "free"
        assert client.get("/api/features/room-3d").status_code == 402


def test_nothing_locks_when_billing_is_off(tmp_path) -> None:
    client, _ = build(tmp_path, trial_days=0, billing_enforced=False)
    with client:
        assert client.get("/api/memories").status_code == 200
        assert client.get("/api/billing/me").json()["state"] == "active"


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
    assert me["state"] == "active" and me["plan"]["id"] == "home" and me["membership"]["source"] == "whop"
    assert me["membership"]["manage_url"].endswith("mem_123")

    # Later updates carry no metadata; the stored membership keeps the user link.
    webhook(client, {"type": "membership.updated", "data": membership(status="expired")}, msg_id="msg_2")
    assert client.get("/api/billing/me").json()["state"] == "trial"  # back to the (still running) trial
    set_tier(client, "locked")
    assert client.get("/api/billing/me").json()["state"] == "free"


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
    assert client.get("/api/billing/me").json()["state"] == "trial"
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
        res = client.post("/api/billing/checkout", json={"tier": "home"})
        assert res.status_code == 200 and res.json()["url"] == "https://whop.com/checkout/ch_1/"
        assert seen[0]["variant_id"] == "plan_home_m"
        assert seen[0]["metadata"] == {"recall_user_id": user_id(client), "recall_tier": "home"}
        assert seen[0]["redirect_url"].endswith("/plan?checkout=done")
        assert client.post("/api/billing/checkout", json={"tier": "home", "period": "yearly"}).status_code == 200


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


def test_payment_succeeded_unlocks_the_plan(env) -> None:
    client, _ = env
    set_tier(client, "locked")
    payment = {"id": "pay_1", "status": "paid", "membership_id": "mem_789", "plan_id": "plan_pro_m",
               "user_id": "user_abc", "metadata": {"recall_user_id": user_id(client), "recall_tier": "pro"}}
    res = webhook(client, {"type": "payment.succeeded", "data": payment})
    assert res.json()["result"] == "membership active"
    me = client.get("/api/billing/me").json()
    assert me["state"] == "active" and me["plan"]["id"] == "pro"
    # The membership's own events then keep it in sync (cancel -> back to Free).
    webhook(client, {"type": "membership.updated", "data": membership(status="canceled", plan="plan_pro_m", id="mem_789")},
            msg_id="msg_2")
    assert client.get("/api/billing/me").json()["state"] == "free"


def test_payment_without_membership_is_ignored(env) -> None:
    client, _ = env
    res = webhook(client, {"type": "payment.succeeded", "data": {"id": "pay_2", "metadata": {}}})
    assert res.json()["result"] == "ignored"
