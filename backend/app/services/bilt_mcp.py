"""Bilt Member MCP: sign-in (OAuth 2.1 + PKCE, public client) and read-only tool calls.

Docs: https://mcp.bilt.com/docs. The MCP runs in production against the member's
own Bilt account, so this module only ever calls read-only tools: the tools the
docs list as changing the account are refused here, whatever the caller asks.

Transport is MCP "streamable HTTP": JSON-RPC 2.0 over POST, answered either as
JSON or as a short server-sent-event stream, with an Mcp-Session-Id header.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import re
import secrets
import time
from typing import Any
from urllib.parse import urlencode

import httpx

from app.core.config import Settings
from app.core.errors import BiltError, BiltNotConnectedError

logger = logging.getLogger(__name__)

PROTOCOL_VERSION = "2025-06-18"
# Tools that change the member's account (mcp.bilt.com/docs). Never called.
MUTATING_TOOLS = frozenset({
    "make_reservation",
    "cancel_dining_reservation",
    "book_fitness_class",
    "cancel_fitness_classes_booking",
    "freeze_bilt_card",
    "unfreeze_bilt_card",
})
_MUTATING_WORDS = re.compile(r"(freeze|unfreeze|cancel|book|make|create|update|delete|pay|transfer|lock|unlock)")

NO_CARD_PHRASES = (
    "no bilt card", "no card", "not a cardholder", "not a card holder", "don't have a bilt card",
    "do not have a bilt card", "does not have a bilt card", "no active card", "card not found",
    "no credit card", "not enrolled",
)


def redirect_uri(settings: Settings) -> str:
    return f"http://127.0.0.1:{settings.bilt_callback_port}/callback"


def new_pkce() -> tuple[str, str]:
    """(verifier, S256 challenge)."""
    verifier = secrets.token_urlsafe(64)[:96]
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


def authorize_url(settings: Settings, state: str, challenge: str) -> str:
    query = {
        "response_type": "code",
        "client_id": settings.bilt_client_id,
        "redirect_uri": redirect_uri(settings),
        "scope": settings.bilt_scope,
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "resource": settings.bilt_mcp_url,
    }
    return f"{settings.bilt_auth_url}?{urlencode(query)}"


def is_read_only(name: str) -> bool:
    if name in MUTATING_TOOLS:
        return False
    low = name.lower()
    body = low[4:] if low.startswith(("get_", "list")) else low
    return not _MUTATING_WORDS.search(body)


def pick_tool(tools: list[dict[str, Any]], *keyword_sets: tuple[str, ...], pinned: str = "") -> str | None:
    """First read-only tool whose name (or description) holds every word of a keyword set."""
    names = [t.get("name", "") for t in tools if t.get("name") and is_read_only(t["name"])]
    if pinned:
        return pinned if pinned in names else None
    for words in keyword_sets:
        for t in tools:
            name = t.get("name", "")
            if name not in names:
                continue
            if all(w in name.lower() for w in words):
                return name
    for words in keyword_sets:
        for t in tools:
            name = t.get("name", "")
            text = f"{name} {t.get('description') or ''}".lower()
            if name in names and all(w in text for w in words):
                return name
    return None


def result_text(result: dict[str, Any]) -> str:
    parts = [c.get("text", "") for c in result.get("content") or [] if c.get("type") == "text"]
    if result.get("structuredContent") is not None:
        parts.append(json.dumps(result["structuredContent"]))
    return "\n".join(p for p in parts if p).strip()


def card_evidence(result: dict[str, Any]) -> tuple[bool | None, str]:
    """Does this card tool's answer show a Bilt Card? (True, False, or None = can't tell)."""
    text = result_text(result)
    low = text.lower()
    if any(p in low for p in NO_CARD_PHRASES):
        return False, _short(text)
    if result.get("isError"):
        return None, _short(text) or "The card tool returned an error."
    if not text or low in ("[]", "{}", "null"):
        return False, "The card tool returned nothing."
    return True, _short(text)


def _short(text: str, limit: int = 160) -> str:
    one = " ".join(text.split())
    return one if len(one) <= limit else one[: limit - 1] + "…"


def _read_jsonrpc(response: httpx.Response, want_id: int) -> dict[str, Any]:
    ctype = response.headers.get("content-type", "")
    messages: list[dict[str, Any]] = []
    if "text/event-stream" in ctype:
        for line in response.text.splitlines():
            if line.startswith("data:"):
                try:
                    messages.append(json.loads(line[5:].strip()))
                except ValueError:
                    continue
    else:
        body = response.json()
        messages = body if isinstance(body, list) else [body]
    for msg in messages:
        if msg.get("id") == want_id:
            if "error" in msg:
                err = msg["error"] or {}
                raise BiltError(f"Bilt MCP: {err.get('message') or err}")
            return msg.get("result") or {}
    raise BiltError("Bilt MCP sent no answer to the request.")


class BiltMcpClient:
    """One instance per backend; tokens are passed in per call (see BiltService)."""

    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.settings = settings
        self._transport = transport  # tests inject httpx.MockTransport
        self._sessions: dict[str, str] = {}  # access token hash -> Mcp-Session-Id
        self._next_id = 1

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(timeout=20.0, transport=self._transport)

    # --- OAuth ---------------------------------------------------------------------
    async def exchange_code(self, code: str, verifier: str) -> dict[str, Any]:
        return await self._token({
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri(self.settings),
            "client_id": self.settings.bilt_client_id,
            "code_verifier": verifier,
        })

    async def refresh(self, refresh_token: str) -> dict[str, Any]:
        return await self._token({
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
            "client_id": self.settings.bilt_client_id,
        })

    async def _token(self, form: dict[str, str]) -> dict[str, Any]:
        async with self._client() as client:
            r = await client.post(self.settings.bilt_token_url, data=form)
        if r.status_code >= 400:
            try:
                detail = r.json().get("error_description") or r.json().get("error")
            except ValueError:
                detail = r.text[:200]
            if form["grant_type"] == "refresh_token":
                raise BiltNotConnectedError("Your Bilt sign-in has expired. Connect Bilt again.")
            raise BiltError(f"Bilt sign-in failed: {detail}")
        data = r.json()
        now = time.time()
        return {
            "access_token": data["access_token"],
            "refresh_token": data.get("refresh_token"),
            "access_expires_at": now + float(data.get("expires_in") or 900),
            "refresh_expires_at": now + float(data.get("refresh_expires_in") or 5 * 86400),
        }

    # --- MCP -----------------------------------------------------------------------
    def _rid(self) -> int:
        self._next_id += 1
        return self._next_id

    async def _post(self, client: httpx.AsyncClient, token: str, payload: dict[str, Any], session: str | None):
        headers = {
            "Authorization": f"Bearer {token}",
            "Accept": "application/json, text/event-stream",
            "Content-Type": "application/json",
            "MCP-Protocol-Version": PROTOCOL_VERSION,
        }
        if session:
            headers["Mcp-Session-Id"] = session
        r = await client.post(self.settings.bilt_mcp_url, headers=headers, json=payload)
        if r.status_code == 401:
            raise BiltNotConnectedError("Your Bilt sign-in has expired. Connect Bilt again.")
        if r.status_code == 429:
            raise BiltError("Bilt's limit of 60 calls a minute was reached. Try again in a minute.")
        if r.status_code >= 400:
            raise BiltError(f"Bilt MCP answered {r.status_code}.")
        return r

    async def _session(self, client: httpx.AsyncClient, token: str) -> str | None:
        key = hashlib.sha256(token.encode()).hexdigest()
        if key in self._sessions:
            return self._sessions[key]
        rid = self._rid()
        r = await self._post(client, token, {
            "jsonrpc": "2.0", "id": rid, "method": "initialize",
            "params": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": "recall", "version": "1.0"},
            },
        }, None)
        _read_jsonrpc(r, rid)
        session = r.headers.get("mcp-session-id")
        await self._post(client, token, {"jsonrpc": "2.0", "method": "notifications/initialized"}, session)
        self._sessions[key] = session or ""
        return session

    async def list_tools(self, token: str) -> list[dict[str, Any]]:
        async with self._client() as client:
            session = await self._session(client, token)
            rid = self._rid()
            r = await self._post(client, token, {"jsonrpc": "2.0", "id": rid, "method": "tools/list", "params": {}}, session)
            return list(_read_jsonrpc(r, rid).get("tools") or [])

    async def call_tool(self, token: str, name: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
        if not is_read_only(name):
            raise BiltError(f"Recall only calls read-only Bilt tools; {name} changes the account.")
        async with self._client() as client:
            session = await self._session(client, token)
            rid = self._rid()
            r = await self._post(client, token, {
                "jsonrpc": "2.0", "id": rid, "method": "tools/call",
                "params": {"name": name, "arguments": arguments or {}},
            }, session)
            return _read_jsonrpc(r, rid)
