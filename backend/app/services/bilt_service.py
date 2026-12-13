"""Bilt in Recall: "Free with a Bilt Card" and "Restock with Bilt".

Free with a Bilt Card
- The member signs in with Bilt (Member MCP, OAuth 2.1 + PKCE). Tokens stay here.
- Recall calls a read-only Bilt Card tool. If it shows a card, Home and Business
  are free: a membership row `bilt:<user>` at the Business level, valid for
  BILT_FREE_DAYS (30) after each successful check. When the card can't be
  confirmed later (sign-in expired, card closed, access revoked), the row simply
  runs out at the end of that window: that is the grace period.
- Whop stays the billing for everyone else. A cardholder who also pays on Whop
  is shown a link to cancel it; Recall never cancels billing for them.
- Demo switch (never in production): "act as a Bilt Cardholder" grants the same
  row, marked as a demo, next to the honest result of the real check.

Restock with Bilt
- See app.services.restock for how items are judged low; checkout is a Bilt
  Checkout hosted session (staging) with our own line items.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import secrets
import threading
import time
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlparse

from app.core.config import Settings
from app.core.errors import BiltError, BiltNotConnectedError, ConfigurationError, NotFoundError
from app.repositories import Repositories
from app.repositories.base import to_iso, utc_now_iso
from app.services import restock
from app.services.bilt_checkout import BiltCheckoutClient
from app.services.bilt_mcp import BiltMcpClient, authorize_url, card_evidence, new_pkce, pick_tool, result_text
from app.services.bilt_store import BiltStore
from app.services.billing_service import BillingService

logger = logging.getLogger(__name__)

BILT_PREFIX = "bilt:"
MEMBER_CACHE_SECONDS = 300  # 60 MCP calls a minute per member: don't re-read on every page view
PENDING_SECONDS = 600
TERMINAL = {"COMPLETED", "CANCELLED", "EXPIRED", "FAILED", "REVERSED"}


def _iso(ts: float | None) -> str | None:
    return to_iso(datetime.fromtimestamp(ts, UTC)) if ts else None


class BiltService:
    def __init__(
        self,
        settings: Settings,
        repos: Repositories,
        billing: BillingService,
        store: BiltStore | None = None,
        mcp: BiltMcpClient | None = None,
        checkout: BiltCheckoutClient | None = None,
    ) -> None:
        self.settings = settings
        self.repos = repos
        self.billing = billing
        self.store = store or BiltStore(settings.local_data_dir / "bilt.json")
        self.mcp = mcp or BiltMcpClient(settings)
        self.checkout = checkout or BiltCheckoutClient(settings)
        self._listener: ThreadingHTTPServer | None = None
        self._listener_lock = threading.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None

    # --- sign-in ---------------------------------------------------------------------
    def start_connect(self, user_id: str) -> str:
        verifier, challenge = new_pkce()
        state = secrets.token_urlsafe(24)
        self.store.update(user_id, pending={"state": state, "verifier": verifier, "expires_at": time.time() + PENDING_SECONDS})
        try:
            self._loop = asyncio.get_running_loop()
        except RuntimeError:
            self._loop = None
        self._ensure_listener()
        return authorize_url(self.settings, state, challenge)

    async def complete_connect(self, state: str, code: str) -> str:
        found = self.store.find_pending(state)
        if not found:
            raise BiltError("That Bilt sign-in link is unknown or was already used. Start again from Recall.")
        user_id, pending = found
        if float(pending.get("expires_at") or 0) < time.time():
            self.store.update(user_id, pending=None)
            raise BiltError("That Bilt sign-in took too long. Start again from Recall.")
        tokens = await self.mcp.exchange_code(code, pending["verifier"])
        self.store.update(user_id, pending=None, tokens=tokens, connected_at=utc_now_iso(), member=None)
        try:
            await self.check_card(user_id)
        except (BiltError, BiltNotConnectedError) as exc:
            logger.warning("Bilt card check after sign-in failed: %s", exc)
        return user_id

    def disconnect(self, user_id: str) -> None:
        """Forget the tokens. A card already confirmed stays free until its window ends."""
        self.store.update(user_id, tokens=None, member=None, pending=None)

    async def _token(self, user_id: str) -> str:
        tokens = self.store.get(user_id).get("tokens")
        if not tokens:
            raise BiltNotConnectedError("Connect Bilt first.")
        if float(tokens.get("access_expires_at") or 0) - 60 > time.time():
            return tokens["access_token"]
        if not tokens.get("refresh_token") or float(tokens.get("refresh_expires_at") or 0) < time.time():
            self.store.update(user_id, tokens=None)
            raise BiltNotConnectedError("Your Bilt sign-in has expired. Connect Bilt again.")
        try:
            fresh = await self.mcp.refresh(tokens["refresh_token"])
        except BiltNotConnectedError:
            self.store.update(user_id, tokens=None)
            raise
        if not fresh.get("refresh_token"):
            fresh["refresh_token"] = tokens["refresh_token"]
            fresh["refresh_expires_at"] = tokens.get("refresh_expires_at")
        self.store.update(user_id, tokens=fresh)
        return fresh["access_token"]

    # --- the OAuth redirect listener -----------------------------------------------------
    def _ensure_listener(self) -> None:
        """Bilt only redirects to http://127.0.0.1:45454/callback, so listen there."""
        with self._listener_lock:
            if self._listener is not None:
                return
            service = self

            class Handler(BaseHTTPRequestHandler):
                def log_message(self, *_: Any) -> None:  # keep codes out of logs
                    return

                def do_GET(self) -> None:  # noqa: N802
                    url = urlparse(self.path)
                    if url.path != "/callback":
                        self.send_response(404)
                        self.end_headers()
                        return
                    q = parse_qs(url.query)
                    outcome = service._handle_callback(q.get("state", [""])[0], q.get("code", [""])[0], q.get("error", [""])[0])
                    front = service.settings.frontend_url.split(",")[0]
                    self.send_response(302)
                    self.send_header("Location", f"{front}/plan?bilt={outcome}")
                    self.end_headers()

            try:
                server = ThreadingHTTPServer(("127.0.0.1", self.settings.bilt_callback_port), Handler)
            except OSError as exc:
                raise ConfigurationError(
                    f"Port {self.settings.bilt_callback_port} is busy, and Bilt only redirects sign-ins there. "
                    "Close whatever uses it (another Bilt sign-in, e.g. Claude Code's /mcp) and try again."
                ) from exc
            self._listener = server
            threading.Thread(target=server.serve_forever, name="bilt-oauth-callback", daemon=True).start()
            threading.Timer(PENDING_SECONDS, self._stop_listener).start()

    def _stop_listener(self) -> None:
        with self._listener_lock:
            if self._listener is not None:
                self._listener.shutdown()
                self._listener.server_close()
                self._listener = None

    def _handle_callback(self, state: str, code: str, error: str) -> str:
        if error or not code or not state:
            return "cancelled" if error == "access_denied" else "error"
        coro = self.complete_connect(state, code)
        try:
            if self._loop and self._loop.is_running():
                asyncio.run_coroutine_threadsafe(coro, self._loop).result(timeout=60)
            else:
                asyncio.run(coro)
        except Exception as exc:  # noqa: BLE001 - shown to the user as ?bilt=error
            logger.warning("Bilt sign-in failed: %s", exc)
            return "error"
        threading.Thread(target=self._stop_listener, daemon=True).start()
        return "connected"

    # --- the card ---------------------------------------------------------------------------
    async def check_card(self, user_id: str) -> dict[str, Any]:
        token = await self._token(user_id)
        tools = await self.mcp.list_tools(token)
        tool = pick_tool(
            tools, ("card", "account"), ("card", "summary"), ("card", "balance"), ("card",),
            pinned=self.settings.bilt_card_tool.strip(),
        )
        checked = {"checked_at": utc_now_iso(), "tool": tool}
        if tool is None:
            card = {**checked, "has_card": None, "evidence": "Bilt's MCP offers no read-only Bilt Card tool."}
        else:
            try:
                has, evidence = card_evidence(await self.mcp.call_tool(token, tool))
            except BiltError as exc:
                has, evidence = None, exc.message
            card = {**checked, "has_card": has, "evidence": evidence}
        prev = self.store.get(user_id).get("card") or {}
        card["demo"] = bool(prev.get("demo"))
        self.store.update(user_id, card=card)
        if card["has_card"]:
            self._grant(user_id, demo=False)
        return card

    def set_demo(self, user_id: str, on: bool) -> None:
        if not self.billing.dev_override_allowed():
            raise ConfigurationError("The Bilt Cardholder demo switch is turned off on this server.")
        card = self.store.get(user_id).get("card") or {}
        card["demo"] = on
        self.store.update(user_id, card=card)
        if on:
            self._grant(user_id, demo=True)
        else:
            row = self.repos.billing.get_membership(f"{BILT_PREFIX}{user_id}")
            if row and row.get("plan_id") == "bilt_demo":
                self.repos.billing.delete_membership(f"{BILT_PREFIX}{user_id}")
                self.billing._forget(user_id)

    def _grant(self, user_id: str, *, demo: bool) -> None:
        mid = f"{BILT_PREFIX}{user_id}"
        existing = self.repos.billing.get_membership(mid)
        if demo and existing and existing.get("plan_id") == "bilt_card" and self._still_valid(existing):
            return  # a real card already covers it
        until = datetime.now(UTC) + timedelta(days=self.settings.bilt_free_days)
        self.repos.billing.upsert_membership({
            "membership_id": mid,
            "user_id": user_id,
            "tier": "pro",
            "status": "active",
            "plan_id": "bilt_demo" if demo else "bilt_card",
            "current_period_end": to_iso(until),
            "cancel_at_period_end": False,
            "manage_url": None,
            "updated_at": utc_now_iso(),
        })
        self.billing._forget(user_id)

    @staticmethod
    def _still_valid(row: dict[str, Any]) -> bool:
        end = row.get("current_period_end")
        if not end:
            return False
        d = end if isinstance(end, datetime) else datetime.fromisoformat(str(end).replace("Z", "+00:00"))
        return d > datetime.now(UTC)

    # --- member info -----------------------------------------------------------------------
    async def member_info(self, user_id: str, force: bool = False) -> dict[str, Any]:
        cached = self.store.get(user_id).get("member")
        if cached and not force and time.time() - float(cached.get("fetched_at") or 0) < MEMBER_CACHE_SECONDS:
            return cached
        token = await self._token(user_id)
        tools = await self.mcp.list_tools(token)
        info: dict[str, Any] = {"fetched_at": time.time()}
        wanted = {
            "points": (("points", "balance"), ("points",), ("rewards",)),
            "home": (("lease",), ("unit",), ("rent", "balance"), ("housing",)),
            "offers": (("offers",), ("perks",)),
        }
        for key, words in wanted.items():
            tool = pick_tool(tools, *words)
            if not tool:
                continue
            try:
                info[key] = {"tool": tool, "text": result_text(await self.mcp.call_tool(token, tool))[:1200]}
            except BiltError as exc:
                info[key] = {"tool": tool, "error": exc.message}
        self.store.update(user_id, member=info)
        return info

    async def tool_names(self, user_id: str) -> list[dict[str, Any]]:
        token = await self._token(user_id)
        from app.services.bilt_mcp import is_read_only

        return [
            {"name": t.get("name"), "description": (t.get("description") or "")[:200], "read_only": is_read_only(t.get("name", ""))}
            for t in await self.mcp.list_tools(token)
        ]

    # --- status ---------------------------------------------------------------------------
    def status(self, user_id: str) -> dict[str, Any]:
        state = self.store.get(user_id)
        tokens = state.get("tokens") or {}
        connected = bool(tokens) and float(tokens.get("refresh_expires_at") or tokens.get("access_expires_at") or 0) > time.time()
        row = self.repos.billing.get_membership(f"{BILT_PREFIX}{user_id}")
        covered = bool(row) and self._still_valid(row)
        whop = [
            r for r in self.repos.billing.memberships_for_user(user_id)
            if not str(r["membership_id"]).startswith((BILT_PREFIX, "dev:")) and r["status"] in ("active", "trialing")
        ]
        card = state.get("card") or {}
        return {
            "connected": connected,
            "connected_at": state.get("connected_at"),
            "card": {
                "has_card": card.get("has_card"),
                "checked_at": card.get("checked_at"),
                "tool": card.get("tool"),
                "evidence": card.get("evidence"),
                "demo": bool(card.get("demo")),
            },
            "free_until": row.get("current_period_end") if covered and row else None,
            "free_source": (row.get("plan_id") if covered and row else None),
            "free_days": self.settings.bilt_free_days,
            "whop_manage_url": next((r.get("manage_url") for r in whop if r.get("manage_url")), None),
            "whop_active": bool(whop),
            "member": state.get("member"),
            "checkout_configured": self.settings.bilt_checkout_configured,
            "demo_allowed": self.billing.dev_override_allowed(),
        }


class RestockService:
    def __init__(self, settings: Settings, repos: Repositories, bilt: BiltService) -> None:
        self.settings = settings
        self.repos = repos
        self.bilt = bilt
        self.store = bilt.store

    def _sightings(self, user_id: str, item: restock.Consumable) -> list[datetime]:
        times: list[datetime] = []
        for name in dict.fromkeys((item.name.lower(), *item.synonyms)):
            obj = self.repos.objects.find_by_name(user_id, name)
            if not obj:
                continue
            for o in self.repos.observations.list_for_object(user_id, obj["id"]):
                raw = o.get("observed_at")
                if raw is None:
                    continue
                t = raw if isinstance(raw, datetime) else datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
                times.append(t if t.tzinfo else t.replace(tzinfo=UTC))
        return times

    def items(self, user_id: str, now: datetime | None = None) -> list[dict[str, Any]]:
        now = now or datetime.now(UTC)
        low_flags = set(self.store.get(user_id).get("running_low") or [])
        out = []
        for item in restock.CONSUMABLES:
            est = restock.estimate(
                item, self._sightings(user_id, item), now,
                lead_days=self.settings.restock_lead_days, gone_hours=self.settings.restock_gone_hours,
            )
            manual = item.id in low_flags
            out.append({
                "id": item.id, "name": item.name, "unit": item.unit, "price_cents": item.price_cents,
                **est,
                "running_low": manual,
                "in_cart": manual or est["status"] in ("low", "out"),
            })
        return out

    def set_running_low(self, user_id: str, item_id: str, low: bool) -> None:
        if item_id not in restock.BY_ID:
            raise NotFoundError(f"Unknown item {item_id}.")
        flags = set(self.store.get(user_id).get("running_low") or [])
        (flags.add if low else flags.discard)(item_id)
        self.store.update(user_id, running_low=sorted(flags))

    async def checkout(self, user_id: str, lines: list[tuple[str, int]], source: str, return_path: str) -> dict[str, Any]:
        cart = [(restock.BY_ID[i], q) for i, q in lines if i in restock.BY_ID and q > 0]
        if not cart:
            raise NotFoundError("The cart is empty.")
        items = restock.line_items(cart)
        customer = "recall_" + hashlib.sha256(user_id.encode()).hexdigest()[:24]
        basis = f"{user_id}|{datetime.now(UTC).date()}|" + ",".join(f"{c.id}x{q}" for c, q in sorted(cart, key=lambda x: x[0].id))
        base = "recall-" + hashlib.sha256(basis.encode()).hexdigest()[:16]
        orders: list[dict[str, Any]] = list(self.store.get(user_id).get("orders") or [])
        attempt = sum(1 for o in orders if str(o.get("order_id", "")).startswith(base) and o.get("status") in TERMINAL)
        order_id = base if attempt == 0 else f"{base}-{attempt}"
        front = self.settings.frontend_url.split(",")[0]
        page = f"{front}{return_path}"
        sep = "&" if "?" in page else "?"
        session = await self.bilt.checkout.create_session(
            customer_id=customer,
            order_id=order_id,
            line_items=items,
            idempotency_key=order_id,  # a double click or retry returns the same session
            redirects={
                "paymentSuccess": f"{page}{sep}checkout=success",
                "sessionCancel": f"{page}{sep}checkout=cancel",
                "sessionExpired": f"{page}{sep}checkout=expired",
            },
            metadata={"source": source},
        )
        session_id = session.get("sessionId")
        launch = session.get("launchCode")
        if not session_id:
            raise BiltError("Bilt Checkout did not return a session.")
        total = sum(i["amountCents"] for i in items)
        record = {
            "session_id": session_id, "order_id": order_id, "status": session.get("status") or "OPEN",
            "source": source, "total_cents": total, "created_at": utc_now_iso(),
            "items": [{"id": c.id, "name": c.name, "quantity": q} for c, q in cart],
        }
        orders = [o for o in orders if o.get("session_id") != session_id] + [record]
        self.store.update(user_id, orders=orders[-20:])
        if not launch:
            # Replay of a session whose launch was already used: nothing to open.
            return {**record, "url": None}
        return {**record, "url": self.bilt.checkout.page_url(session_id, launch)}

    async def order(self, user_id: str, session_id: str) -> dict[str, Any]:
        orders: list[dict[str, Any]] = list(self.store.get(user_id).get("orders") or [])
        record = next((o for o in orders if o.get("session_id") == session_id), None)
        if record is None:
            raise NotFoundError("No Restock order with that id.")
        data = await self.bilt.checkout.get_session(session_id)
        record["status"] = data.get("status") or record["status"]
        record["checkout_payment_id"] = data.get("checkoutPaymentId")
        if record["status"] == "COMPLETED":
            # Paid: what was bought is no longer running low.
            flags = set(self.store.get(user_id).get("running_low") or []) - {i["id"] for i in record["items"]}
            self.store.update(user_id, running_low=sorted(flags))
        self.store.update(user_id, orders=orders)
        return record

    def orders(self, user_id: str) -> list[dict[str, Any]]:
        return list(reversed(self.store.get(user_id).get("orders") or []))
