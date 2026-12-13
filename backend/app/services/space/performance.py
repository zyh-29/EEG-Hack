"""One session, one validated geometry key. No decoded images retained here."""

import hashlib
import json
import sys
import time

from app.services.space.rig import checked_lens


def high_water_mib():
    try:
        import resource

        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return peak / (1024**2 if sys.platform == "darwin" else 1024)
    except (ImportError, AttributeError, OSError):
        return None


def signature(session, live):
    result = []
    for c in live:
        d = c.device_id
        if d not in session.map.profiles:
            raise ValueError("Station changed. Check calibration.")
        p = session.map.profiles[d]
        checked_lens(c, p)
        refs = session.map.references
        result.append(
            (
                session.environment,
                d,
                c.source.capture_session_id,
                json.dumps(p, sort_keys=True),
                refs.poses[d].tobytes() if refs else None,
                hashlib.sha256(c.image.data).digest(),
            )
        )
    return tuple(result)


def report(s, started, cpu, parts, reused=False):
    elapsed = time.monotonic() - started
    s.update_ms = round(1000 * elapsed, 2)
    frames = s.timing.get("frames", {}).values()
    age = max((f["age_ms"] for f in frames), default=None)
    s.timing["performance"] = dict(
        **parts,
        reused=reused,
        process_cpu_pct=round(
            100 * (time.process_time() - cpu) / max(1e-6, elapsed), 2
        ),
        process_peak_mib=high_water_mib(),
        gpu_pct=None,
        gpu_mib=None,
        end_to_end_ms=age + s.update_ms
        if age is not None and s.timing.get("upper_ms") is not None
        else None,
        buffer_bytes=sum(b["bytes"] for b in s.timing.get("buffers", {}).values()),
    )
