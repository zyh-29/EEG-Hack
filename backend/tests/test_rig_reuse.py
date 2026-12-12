import asyncio
from types import SimpleNamespace
import numpy as np
from app.core.config import Settings
from app.services.space.sync import FramePool
from app.services.space.space_service import SpaceService
from app.services.space.performance import signature
from app.services.vision_service import MockVisionService
from tests.test_fixed_map import scene, PlaneDepth
from tests.test_frame_pool import timed
from tests.test_rig import camera


def test_static_verify_reconnect_and_invalidate(monkeypatch):
    from app.services.space import space_service, performance
    import time

    # Control session time independently of asyncio scheduling and expensive OpenCV rounds.
    clock = SimpleNamespace(monotonic=lambda: tick[0], process_time=time.process_time)
    tick = [100.0]
    monkeypatch.setattr(space_service, "time", clock)
    monkeypatch.setattr(performance, "time", clock)
    frames, profiles = scene()
    cfg = Settings(rig_reuse=True, rig_verify_s=6, rig_max_age_ms=5000)
    pool = FramePool(cfg)
    svc = SpaceService(
        cfg, SimpleNamespace(rig_pool=pool), MockVisionService(), PlaneDepth(profiles)
    )
    svc.switch_mode("u", "demo", profiles)
    s = svc._session("u")
    detected = []

    async def detect(user, c):
        if s.published_timing:
            assert s.published_timing["group_id"] != s.timing["group_id"]
            assert s.published_timing["completed"]
        detected.append(c.device_id)
        return []

    svc._detect = detect

    def solve(n, session="one"):
        for c in frames:
            pool.add("u", timed(c, n, session=session))
        asyncio.run(svc._round("u", s))

    solve(1)
    assert s.status == "live", s.message
    original = s.last_good
    assert s.timing["performance"]["depth_ms"] > 0 and s.timing["upload_Bps"] > 0
    tick[0] += 1
    solve(2)
    assert (
        len(detected) == 3
        and s.last_good == original
        and s.timing["performance"]["reused"]
    )
    tick[0] += 6
    s.last_group_at = tick[0] - 1
    solve(3)
    assert len(detected) == 6
    tick[0] += 1
    solve(4, "new")
    assert len(detected) == 9
    tick[0] += 6
    solve(5, "new")
    assert len(detected) == 12
    frames[0] = camera("a", np.full((1080, 1920), 255, np.uint8), 5)
    solve(6, "new")
    assert not s.verified_key and s.status == "searching" and len(detected) == 15
    assert "not detected" in s.message
    assert s.last_good
    k = signature(s, frames)
    profiles["a"]["version"] = "other"
    assert signature(s, frames) != k
    profiles["a"]["version"] = "shared"
    profiles["a"]["pose"]["c2w"][0][3] += 0.12
    assert signature(s, frames) != k
    svc.switch_mode("u")
    assert not svc._session("u").verified_key
