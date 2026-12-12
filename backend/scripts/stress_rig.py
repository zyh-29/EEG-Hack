"""Paced, in-process three-phone fixture. No network, GPU, real detector or recordings."""

import argparse
import asyncio
from datetime import UTC, datetime
import json
from pathlib import Path
import resource
import subprocess
import sys
import time
from types import SimpleNamespace

import cv2
import numpy as np

from app.core.config import Settings
from app.services.space.space_service import SpaceService
from app.services.space.sync import FramePool
from app.services.vision_service import MockVisionService
from tests.test_fixed_map import PlaneDepth, scene
from tests.test_frame_pool import timed


def rss():
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (
        1024**2 if sys.platform == "darwin" else 1024
    )


async def exercise(seconds, period, output, optimized=False):
    cv2.setNumThreads(1)
    frames, profiles = scene()
    settings = Settings(_env_file=None, rig_sync="strict", rig_reuse=optimized)
    pool = FramePool(settings)
    service = SpaceService(
        settings,
        SimpleNamespace(rig_pool=pool),
        MockVisionService(),
        PlaneDepth(profiles),
    )
    service.switch_mode("benchmark", "demo", profiles)
    session = service._session("benchmark")

    async def empty(*args):
        return []

    service._detect = empty
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    reused = 0
    started = datetime.now(UTC).isoformat()
    start, cpu, mem = time.monotonic(), time.process_time(), rss()
    times, heights, failures, history = [], [], [], []
    peak = sent = tick = offline = verified = 0
    recovered = False
    while time.monotonic() - start < seconds:
        tick += 1
        before = time.monotonic()
        now = datetime.now(UTC)
        outage = tick in (4, 5)
        for i, c in enumerate(frames):
            if i == 2 and outage:
                continue
            frame = timed(
                c,
                tick,
                age=40 + i * 5,
                offset=i * 230,
                session="new" if i == 2 and tick > 5 else "first",
                now=now,
            )
            pool.add("benchmark", frame)
            sent += len(c.image.data)
        peak = max(peak, pool.bytes)
        old = session.last_good
        try:
            await service._round("benchmark", session)
            if outage:
                offline += 1
                if old != session.last_good:
                    failures.append([tick, "published during disconnection"])
            elif (
                session.timing.get("performance", {}).get("reused")
                and session.status == "live"
            ):
                reused += 1
                times.append((time.monotonic() - before) * 1000)
            elif session.last_good is None or session.last_good == old:
                failures.append([tick, session.message])
            else:
                verified += 1
                recovered |= tick > 5
                times.append((time.monotonic() - before) * 1000)
                if session.scan is not None:
                    heights.append(float(np.median(session.scan.vertices[:, 1])))
        except Exception as exc:
            failures.append([tick, str(exc)])
        elapsed = time.monotonic() - start
        if tick == 1 or tick % 10 == 0:
            history.append([round(elapsed, 2), round(rss(), 2), pool.bytes, verified])
            print(history[-1], flush=True)
        await asyncio.sleep(
            max(0, min(seconds - elapsed, period - (time.monotonic() - before)))
        )
    elapsed = time.monotonic() - start
    result = dict(
        schema="recall.stress/1",
        fixture="synthetic 1920x1080 JPEG, analytic plane, no detections",
        sha=sha,
        reused=reused,
        started=started,
        seconds=elapsed,
        period_s=period,
        optimized=optimized,
        groups=tick,
        verified=verified,
        cpu_pct=100 * (time.process_time() - cpu) / elapsed,
        gpu_pct=None,
        high_water_mib=[mem, rss()],
        peak_buffer_bytes=peak,
        dropped=sum(pool.drops.values()),
        input_bytes=sent,
        network_bytes=None,
        object_drift_m=None,
        outage_ticks=offline,
        recovered=recovered,
        errors=failures,
        history_s_peak_mib_buffer_valid=history,
        median_ms=float(np.median(times)) if times else None,
        p95_ms=float(np.percentile(times, 95)) if times else None,
        max_plane_error_m=max((abs(h - 0.74) for h in heights), default=None),
    )
    output.write_text(json.dumps(result, indent=2, allow_nan=False))
    print({k: v for k, v in result.items() if not isinstance(v, list)}, flush=True)
    if failures or not verified:
        raise SystemExit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--seconds", type=float, default=1800)
    parser.add_argument("--period", type=float, default=3)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--optimized", action="store_true")
    args = parser.parse_args()
    if not 0 < args.seconds <= 86400 or not 0.1 <= args.period <= 60:
        parser.error("Invalid duration or interval")
    asyncio.run(exercise(args.seconds, args.period, args.output, args.optimized))
