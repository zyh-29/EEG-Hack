"""Time a Suggestions run against live String, call by call.

From backend/ (with STRING_API_KEY in backend/.env):

    python scripts/time_suggestions.py              # Find Trending
    python scripts/time_suggestions.py --mode restock

It runs the real pipeline (same code as the Suggestions page) on a sample
store-simulator shelf, and times every String call: search, extract and
browser visit. It prints where the time went and saves the full timeline to
scripts/suggestions-trace.json, which can be replayed offline.

Nothing secret is printed or saved: no keys, no headers, only the queries,
page addresses and how long each call took. The run is saved to the local
database like any other Suggestions run.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import get_settings  # noqa: E402
from app.core.container import build_container  # noqa: E402
from app.schemas.suggestions import ShelfProduct, SuggestionRequest  # noqa: E402

USER = "00000000-0000-4000-8000-000000000001"
TRACE = Path(__file__).with_name("suggestions-trace.json")

# A small mixed shop, with two products selling out (for --mode restock).
SHELF = [
    ("Phone Case", "Electronics", 19.99, 2, 10),
    ("Wireless Earbuds", "Electronics", 49.99, 6, 6),
    ("USB-C Charger", "Electronics", 24.99, 3, 8),
    ("Graphic T-Shirt", "Apparel", 12.99, 10, 12),
    ("Hoodie", "Apparel", 34.99, 7, 8),
    ("Sea Salt Potato Chips", "Grocery", 3.99, 14, 14),
    ("Sparkling Water", "Grocery", 1.49, 20, 24),
    ("Ceramic Coffee Mug", "Home & Kitchen", 9.99, 9, 10),
]


class Timed:
    """Wraps the String client and records every call."""

    def __init__(self, inner, t0: float) -> None:
        self.inner = inner
        self.t0 = t0
        self.calls: list[dict] = []

    async def _time(self, method: str, target: str, coro):
        start = time.perf_counter()
        entry = {"method": method, "target": target[:160], "start": round(start - self.t0, 2)}
        try:
            result = await coro
            entry["ok"] = True
            return result
        except asyncio.CancelledError:
            entry["ok"] = False
            entry["error"] = "stopped early"  # a live browser closed once the data was in
            raise
        except Exception as exc:
            entry["ok"] = False
            entry["error"] = getattr(exc, "reason", None) or type(exc).__name__
            raise
        finally:
            entry["seconds"] = round(time.perf_counter() - start, 2)
            self.calls.append(entry)

    async def search(self, query: str, limit: int = 10):
        return await self._time("search", query, self.inner.search(query, limit))

    async def extract(self, url: str, schema: dict):
        return await self._time("extract", url, self.inner.extract(url, schema))

    async def visit(self, url: str, on_watch):
        return await self._time("visit", url, self.inner.visit(url, on_watch))


async def main(mode: str) -> int:
    settings = get_settings()
    container = build_container(settings)
    service = container.suggestions
    if service is None or service.client is None:
        print("STRING_API_KEY is not set in backend/.env, so there is nothing to time.")
        return 1

    t0 = time.perf_counter()
    timed = Timed(service.client, t0)
    service.client = timed
    req = SuggestionRequest(
        source="simulator", mode=mode, store_name="Timing test",
        products=[ShelfProduct(name=n, category=c, price=p, stock=s, max=m) for n, c, p, s, m in SHELF],
    )  # fmt: skip

    run = await service.start(USER, req)
    phases: list[tuple[str, float]] = [(run.status, 0.0)]
    task = asyncio.ensure_future(service.wait())
    while not task.done():
        if run.status != phases[-1][0]:
            phases.append((run.status, round(time.perf_counter() - t0, 1)))
        await asyncio.sleep(0.1)
    total = round(time.perf_counter() - t0, 1)
    if run.status != phases[-1][0]:
        phases.append((run.status, total))

    print(f"\nRun {run.status} in {total}s (mode {mode})")
    if run.error:
        print(f"Error: {run.error}")
    print("\nPhases (second the phase started):")
    for name, at in phases:
        print(f"  {at:7.1f}s  {name}")

    print("\nString calls:")
    print(f"  {'call':8} {'count':>5} {'total s':>8} {'median':>7} {'max':>6} {'failed':>6}")
    for method in ("search", "extract", "visit"):
        rows = [c for c in timed.calls if c["method"] == method]
        if not rows:
            continue
        secs = [c["seconds"] for c in rows]
        failed = sum(not c.get("ok") for c in rows)
        print(
            f"  {method:8} {len(rows):5d} {sum(secs):8.1f} {statistics.median(secs):7.1f} {max(secs):6.1f} {failed:6d}"
        )

    print("\nSlowest 10 calls:")
    for c in sorted(timed.calls, key=lambda c: -c["seconds"])[:10]:
        status = "ok" if c.get("ok") else f"failed ({c.get('error', 'stopped')})"
        print(f"  {c['seconds']:6.1f}s  at {c['start']:6.1f}s  {c['method']:7}  {status:20}  {c['target'][:80]}")

    print("\nTrend lists read:")
    for s in run.sources:
        if s.kind == "trend":
            print(f"  {s.status:9} {s.source:12} {s.list_kind or '':12} {s.category:16} {s.offers} products  {s.error or ''}")

    TRACE.write_text(
        json.dumps({"mode": mode, "total": total, "status": run.status, "phases": phases, "calls": timed.calls}, indent=2)
    )
    print(f"\nFull timeline saved to {TRACE}")
    return 0 if run.status == "done" else 2


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--mode", choices=["trending", "restock"], default="trending")
    sys.exit(asyncio.run(main(parser.parse_args().mode)))
