"""Thin client for the Whop REST API (https://docs.whop.com/api-reference).

Used server-side only:
- create a checkout configuration for a plan (returns a hosted purchase_url)
- retrieve a membership (to confirm a purchase without waiting for the webhook)
- verify webhook signatures (Standard Webhooks: webhook-id/-timestamp/-signature)
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import time
from collections.abc import Mapping
from typing import Any

import httpx

from app.core.config import Settings
from app.core.errors import WebhookVerificationError, WhopError

logger = logging.getLogger(__name__)

WEBHOOK_TOLERANCE_SECONDS = 5 * 60


class WhopClient:
    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.settings = settings
        self._transport = transport  # tests inject httpx.MockTransport

    def _headers(self) -> dict[str, str]:
        headers = {
            "Authorization": f"Bearer {self.settings.whop_api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        if self.settings.whop_api_version_date:
            headers["Api-Version-Date"] = self.settings.whop_api_version_date
        return headers

    async def _request(self, method: str, path: str, json: dict[str, Any] | None = None) -> httpx.Response:
        try:
            async with httpx.AsyncClient(
                base_url=self.settings.whop_api_base, timeout=15, transport=self._transport
            ) as client:
                return await client.request(method, path, json=json, headers=self._headers())
        except httpx.HTTPError as exc:
            raise WhopError(f"Could not reach Whop: {exc}") from exc

    @staticmethod
    def _error(res: httpx.Response) -> str:
        try:
            body = res.json()
            err = body.get("error") if isinstance(body, dict) else None
            if isinstance(err, dict):
                return str(err.get("message") or err)
            return str(err or body)
        except ValueError:
            return res.text[:300]

    async def create_checkout(
        self, plan_id: str, metadata: dict[str, str], redirect_url: str | None
    ) -> dict[str, Any]:
        """POST /checkout_configurations -> {id: ch_..., purchase_url: https://whop.com/checkout/...}.

        Whop renamed plans to "variants" (`variant_id`); older API versions take
        `plan_id`. Try the current name first and fall back once."""
        body: dict[str, Any] = {"mode": "payment", "metadata": metadata}
        if redirect_url:
            body["redirect_url"] = redirect_url
        if self.settings.whop_company_id:
            body["account_id"] = self.settings.whop_company_id
        res = await self._request("POST", "/checkout_configurations", {**body, "variant_id": plan_id})
        if res.status_code in (400, 422):
            logger.info("Whop rejected variant_id (%s); retrying with plan_id", self._error(res))
            legacy = {k: v for k, v in body.items() if k != "account_id"}
            res = await self._request("POST", "/checkout_configurations", {**legacy, "plan_id": plan_id})
        if res.status_code >= 400:
            raise WhopError(f"Whop checkout failed ({res.status_code}): {self._error(res)}")
        data = res.json()
        url = data.get("purchase_url")
        if url and url.startswith("/"):
            url = f"https://whop.com{url}"
        data["purchase_url"] = url
        return data

    async def retrieve_membership(self, membership_id: str) -> dict[str, Any]:
        res = await self._request("GET", f"/memberships/{membership_id}")
        if res.status_code == 404:
            raise WhopError("Whop has no membership with that id.")
        if res.status_code >= 400:
            raise WhopError(f"Whop membership lookup failed ({res.status_code}): {self._error(res)}")
        return res.json()


def _secret_key(secret: str) -> bytes:
    # Whop's ws_... secrets are used as raw UTF-8 bytes (prefix included).
    # Standard Webhooks-style whsec_... secrets are base64 after the prefix.
    if secret.startswith("whsec_"):
        return base64.b64decode(secret.removeprefix("whsec_"))
    return secret.encode()


def sign_webhook(secret: str, msg_id: str, timestamp: str, body: bytes) -> str:
    signed = f"{msg_id}.{timestamp}.".encode() + body
    return base64.b64encode(hmac.new(_secret_key(secret), signed, hashlib.sha256).digest()).decode()


def verify_webhook(secret: str, headers: Mapping[str, str], body: bytes, now: float | None = None) -> str:
    """Raise WebhookVerificationError unless the request is signed by Whop.
    Returns the webhook-id (used to drop duplicate deliveries)."""
    if not secret:
        raise WebhookVerificationError("WHOP_WEBHOOK_SECRET is not set; refusing unsigned webhooks.")
    msg_id = headers.get("webhook-id")
    timestamp = headers.get("webhook-timestamp")
    signatures = headers.get("webhook-signature")
    if not (msg_id and timestamp and signatures):
        raise WebhookVerificationError("Missing webhook signature headers.")
    try:
        sent = int(timestamp)
    except ValueError as exc:
        raise WebhookVerificationError("Bad webhook timestamp.") from exc
    if abs((now or time.time()) - sent) > WEBHOOK_TOLERANCE_SECONDS:
        raise WebhookVerificationError("Webhook timestamp is too old or in the future.")
    expected = sign_webhook(secret, msg_id, timestamp, body)
    for part in signatures.split():
        version, _, sig = part.partition(",")
        if version == "v1" and hmac.compare_digest(sig, expected):
            return msg_id
    raise WebhookVerificationError("Webhook signature does not match.")
