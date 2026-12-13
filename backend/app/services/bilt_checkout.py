"""Bilt Checkout (staging): hosted one-time payments for Restock orders.

Docs: https://developers.bilt.com/docs/#checkout-sdk/description/quick-start

1. Mint a partner token (OAuth client credentials, server side only).
2. POST /partner/checkout/v1/checkout-sessions with our own line items and an
   Idempotency-Key -> sessionId + a one-time launchCode (about 5 minutes).
3. The member pays on {page_base}/{sessionId}#launchCode={launchCode}.
4. GET /partner/checkout/v1/checkout-sessions/{sessionId} confirms the outcome.
   (Webhooks are the source of truth in production, but registering an endpoint
   happens at Bilt onboarding, which a hackathon team doesn't get.)
"""

from __future__ import annotations

import logging
import time
from typing import Any

import httpx

from app.core.config import Settings
from app.core.errors import BiltError, ConfigurationError

logger = logging.getLogger(__name__)

SESSIONS_PATH = "/partner/checkout/v1/checkout-sessions"


class BiltCheckoutClient:
    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.settings = settings
        self._transport = transport
        self._token: tuple[str, float] | None = None

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(timeout=20.0, transport=self._transport)

    async def _access_token(self) -> str:
        if not self.settings.bilt_checkout_configured:
            raise ConfigurationError(
                "Bilt Checkout is not configured (set BILT_CHECKOUT_CLIENT_ID and BILT_CHECKOUT_CLIENT_SECRET in backend/.env)."
            )
        if self._token and self._token[1] - 60 > time.time():
            return self._token[0]
        async with self._client() as client:
            r = await client.post(
                self.settings.bilt_checkout_token_url,
                data={
                    "grant_type": "client_credentials",
                    "client_id": self.settings.bilt_checkout_client_id,
                    "client_secret": self.settings.bilt_checkout_client_secret,
                },
            )
        if r.status_code >= 400:
            raise BiltError(f"Bilt Checkout sign-in failed ({r.status_code}).")
        data = r.json()
        self._token = (data["access_token"], time.time() + float(data.get("expires_in") or 900))
        return self._token[0]

    @staticmethod
    def _error(r: httpx.Response) -> BiltError:
        try:
            err = r.json().get("error") or {}
            return BiltError(f"Bilt Checkout: {err.get('code', r.status_code)}: {err.get('message', '')}".rstrip(": "))
        except ValueError:
            return BiltError(f"Bilt Checkout answered {r.status_code}.")

    async def create_session(
        self,
        *,
        customer_id: str,
        order_id: str,
        line_items: list[dict[str, Any]],
        idempotency_key: str,
        redirects: dict[str, str] | None = None,
        metadata: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        token = await self._access_token()
        body: dict[str, Any] = {"integratorCustomerId": customer_id, "orderId": order_id, "lineItems": line_items}
        if redirects:
            body["redirectOverrides"] = redirects
        if metadata:
            body["metadata"] = metadata
        async with self._client() as client:
            r = await client.post(
                f"{self.settings.bilt_checkout_api_base}{SESSIONS_PATH}",
                headers={"Authorization": f"Bearer {token}", "Idempotency-Key": idempotency_key},
                json=body,
            )
        if r.status_code >= 400:
            raise self._error(r)
        return r.json().get("data") or {}

    async def get_session(self, session_id: str) -> dict[str, Any]:
        token = await self._access_token()
        async with self._client() as client:
            r = await client.get(
                f"{self.settings.bilt_checkout_api_base}{SESSIONS_PATH}/{session_id}",
                headers={"Authorization": f"Bearer {token}"},
            )
        if r.status_code >= 400:
            raise self._error(r)
        return r.json().get("data") or {}

    def page_url(self, session_id: str, launch_code: str) -> str:
        # The launch code goes only in the fragment: browsers never send it to a server.
        return f"{self.settings.bilt_checkout_page_base}/{session_id}#launchCode={launch_code}"
