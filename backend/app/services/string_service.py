"""String (usestring.ai): cloud browsers and web access for agents.

Used by Suggestions to read bestseller pages on many stores at once:

- Web Access `POST /v1/search` finds the right page on each store.
- String Browser `POST /v1/sessions` opens a cloud Chrome per store. Its
  `watchUrl` is a live view the app embeds, so the shop owner (and the judges)
  see the browsers reading the stores. Playwright drives it over CDP.
- Web Access `POST /v1/fetch` with a `jsonSchema` turns the page into products.

The API key stays on the server. Docs: https://docs.usestring.ai
"""

from __future__ import annotations

import asyncio
import logging
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import httpx

from app.core.config import Settings
from app.core.errors import RecallError

logger = logging.getLogger(__name__)

PAGE_TEXT_LIMIT = 60_000  # characters of page text kept for LLM extraction

# What one store's bestseller page is turned into.
PRODUCT_LIST_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "products": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "brand": {"type": ["string", "null"]},
                    "gtin": {"type": ["string", "null"]},
                    "category": {"type": ["string", "null"]},
                    "price": {"type": ["number", "null"]},
                    "currency": {"type": ["string", "null"]},
                    "rank": {"type": ["integer", "null"]},
                    "rankCategory": {"type": ["string", "null"]},
                    "rating": {"type": ["number", "null"]},
                    "reviewCount": {"type": ["integer", "null"]},
                    "url": {"type": ["string", "null"]},
                },
                "required": ["name"],
            },
        }
    },
    "required": ["products"],
}


# What a single product page is turned into (to confirm a buy link).
PRODUCT_PAGE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "name": {"type": "string"},
        "brand": {"type": ["string", "null"]},
        "price": {"type": ["number", "null"]},
        "currency": {"type": ["string", "null"]},
        "inStock": {"type": ["boolean", "null"]},
    },
    "required": ["name"],
}


class StringError(RecallError):
    status_code = 502
    code = "string_error"

    def __init__(self, message: str, reason: str = "error") -> None:
        super().__init__(message)
        self.reason = reason  # not_allowed | no_balance | rate_limited | busy | auth | error


@dataclass
class SearchHit:
    title: str
    url: str


@dataclass
class BrowserVisit:
    session_id: str | None
    watch_url: str | None
    page_text: str | None  # None when the page couldn't be driven (e.g. Playwright missing)


OnWatch = Callable[[str | None], Awaitable[None]]


class StringClient(ABC):
    @abstractmethod
    async def search(self, query: str, limit: int = 10) -> list[SearchHit]: ...

    @abstractmethod
    async def visit(self, url: str, on_watch: OnWatch) -> BrowserVisit:
        """Open a cloud browser on `url`. Calls `on_watch` with the live-view link
        as soon as the session exists, then returns the page text."""

    @abstractmethod
    async def extract(self, url: str, schema: dict[str, Any]) -> dict[str, Any] | None:
        """The page as JSON shaped like `schema`, or None if String couldn't fill it."""


class HttpStringClient(StringClient):
    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.settings = settings
        self._transport = transport

    def _client(self, base: str, timeout: float = 60) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=base.rstrip("/"),
            headers={"Authorization": f"Bearer {self.settings.string_api_key.strip()}"},
            timeout=timeout,
            transport=self._transport,
        )

    async def _post(self, base: str, path: str, body: dict[str, Any], timeout: float = 60) -> httpx.Response:
        async with self._client(base, timeout) as http:
            for attempt in range(2):
                res = await http.post(path, json=body)
                if res.status_code == 429 and attempt == 0:
                    wait = min(5.0, float(res.headers.get("Retry-After", "2") or 2))
                    await asyncio.sleep(wait)
                    continue
                break
        _raise_for(res)
        return res

    async def search(self, query: str, limit: int = 10) -> list[SearchHit]:
        res = await self._post(self.settings.string_request_base, "/search", {"query": query})
        return parse_search(res.json())[:limit]

    async def extract(self, url: str, schema: dict[str, Any]) -> dict[str, Any] | None:
        res = await self._post(
            self.settings.string_request_base, "/fetch", {"url": url, "jsonSchema": schema}, timeout=120
        )
        try:
            data = res.json()
        except ValueError:
            return None
        if not isinstance(data, dict):
            return None
        if data.get("extracted") is False or res.headers.get("x-json-schema-applied") == "false":
            return None
        return data

    async def visit(self, url: str, on_watch: OnWatch) -> BrowserVisit:
        body = {"timeout": self.settings.string_session_timeout, "record": True}
        res = await self._post(self.settings.string_browser_base, "/sessions", body)
        info = res.json()
        session = info.get("session") if isinstance(info.get("session"), dict) else info
        session_id = session.get("id") or session.get("sessionId")
        watch_url = session.get("watchUrl")
        cdp_url = session.get("cdpUrl")
        await on_watch(watch_url)
        text: str | None = None
        try:
            if cdp_url:
                text = await self._drive(cdp_url, url)
        finally:
            await self._end(session_id)
        return BrowserVisit(session_id=session_id, watch_url=watch_url, page_text=text)

    async def _drive(self, cdp_url: str, url: str) -> str | None:
        try:
            from playwright.async_api import async_playwright
        except ImportError:  # pragma: no cover - depends on the install
            logger.warning("playwright is not installed; the String browser opens but isn't driven")
            return None
        async with async_playwright() as p:
            browser = await p.chromium.connect_over_cdp(cdp_url)
            try:
                context = browser.contexts[0] if browser.contexts else await browser.new_context()
                page = context.pages[0] if context.pages else await context.new_page()
                await page.goto(url, wait_until="domcontentloaded", timeout=45_000)
                # Scroll so lazy lists load (and the live view shows the agent reading).
                for _ in range(4):
                    await page.mouse.wheel(0, 1400)
                    await page.wait_for_timeout(700)
                text = await page.inner_text("body")
                return text[:PAGE_TEXT_LIMIT]
            finally:
                await browser.close()

    async def _end(self, session_id: str | None) -> None:
        if not session_id:
            return
        try:
            async with self._client(self.settings.string_browser_base, 15) as http:
                await http.delete(f"/sessions/{session_id}")
        except httpx.HTTPError:  # the session also ends on its own timeout
            pass


def _raise_for(res: httpx.Response) -> None:
    if res.is_success:
        return
    try:
        body = res.json()
        reason = body.get("reason") or body.get("error") or body.get("message") or res.text
    except ValueError:
        reason = res.text
    reason = str(reason)[:300]
    status = res.status_code
    if status == 401:
        raise StringError("String rejected the API key. Check STRING_API_KEY.", "auth")
    if status == 402:
        raise StringError("The String account is out of credits.", "no_balance")
    if status == 403:
        raise StringError(f"String doesn't allow this site for this account: {reason}", "not_allowed")
    if status == 429 or "concurrency_limit" in reason:
        raise StringError("String is busy (rate or browser limit). Try again in a moment.", "rate_limited")
    raise StringError(f"String request failed ({status}): {reason}")


def parse_search(data: Any) -> list[SearchHit]:
    """Search results, whatever list key the response uses."""
    items: list[Any] = []
    if isinstance(data, list):
        items = data
    elif isinstance(data, dict):
        for key in ("results", "organic", "organic_results", "items", "data", "web"):
            value = data.get(key)
            if isinstance(value, dict):
                value = value.get("results") or value.get("organic")
            if isinstance(value, list):
                items = value
                break
    hits: list[SearchHit] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        url = item.get("url") or item.get("link") or item.get("href")
        if isinstance(url, str) and url.startswith("http"):
            hits.append(SearchHit(title=str(item.get("title") or ""), url=url))
    return hits


def build_string_client(settings: Settings) -> StringClient | None:
    return HttpStringClient(settings) if settings.string_configured else None
