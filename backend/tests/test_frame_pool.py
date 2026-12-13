from dataclasses import replace
from datetime import UTC, datetime, timedelta

from app.core.config import Settings
from app.services.space.sync import FramePool
from tests.test_fixed_map import scene


def timed(c, seq=1, age=100, offset=0, session="session", uncertain=5, now=None):
    t = (now or datetime.now(UTC))-timedelta(milliseconds=age)
    return replace(c, seq=seq, source=c.source.model_copy(update=dict(
        captured_at=t-timedelta(milliseconds=offset), received_at=t+timedelta(milliseconds=20),
        clock_offset_ms=offset, clock_rtt_ms=8, clock_uncertainty_ms=uncertain,
        capture_session_id=session, frame_sequence=seq)))


def test_offsets_pairing_skew_and_clock_uncertainty():
    cameras, p = scene()
    pool = FramePool(Settings())
    pool.bind("u", p)
    now = datetime.now(UTC)
    for c,offset in zip(cameras,[4500,-3400,35]):
        pool.add("u", timed(c, offset=offset, now=now))
    pool.add("u",timed(cameras[0],2,age=35,now=now))
    chosen, info = pool.select("u","demo",p,"strict")
    assert [c.seq for c in chosen]==[1,1,1] and info["capture_skew_ms"] == 0
    assert len({c.source.group_id for c in chosen})==1 and info["upper_ms"]==10
    for c in cameras:
        pool.add("u",timed(c,3,uncertain=65))
    assert not pool.select("u","demo",p,"strict")[0]
    assert pool.select("u","demo",p,"synchronized")[0]


def test_expiry_overflow_restart_and_version():
    cams, p = scene()
    pool = FramePool(Settings(rig_capacity=2))
    pool.bind("u",p)
    for seq in [1,2,3,2,3]:
        pool.add("u",timed(cams[0],seq))
    assert len(pool.queues["u","a"]) == 2 and pool.drops["u","a"]==3
    pool.add("u",timed(cams[0],1,session="restart"))
    assert len(pool.queues["u","a"])==1
    for c in cams[1:]:
        pool.add("u",timed(c,age=4000))
    assert not pool.select("u","demo",p,"best")[0]
    assert not pool.select("other","demo",p,"best")[0]
    for c in cams[1:]:
        pool.add("u",timed(c,2))
    assert not pool.select("u","other",p,"best")[0]
    for profile in p.values():
        profile["version"]="new"
    pool.bind("u",p)
    assert pool.bytes == 0
    for c in cams:
        pool.add("u",c)
    assert not pool.select("u","demo",p,"strict")[0]
    pool.expire(float("inf"))
    assert not pool.bytes


def test_clock_endpoint_and_delayed_uploads(client):
    assert client.get("/api/watch/clock").json()["server_ms"] > 0
    cams,p=scene()
    pool=FramePool(Settings())
    pool.bind("u",p)
    for c,age in zip(cams,[50,50,750]):
        pool.add("u",timed(c,age=age))
    frames,info=pool.select("u","demo",p,"best")
    assert not frames and info["quality"]=="unsynchronized"


def test_inconsistent_clock_and_byte_cap():
    cams,p=scene()
    pool=FramePool(Settings(rig_buffer_mb=1))
    pool.bind("u",p)
    c=timed(cams[0])
    c.source.clock_offset_ms=3000
    pool.add("u",c)
    assert "camera_a" in pool.select("u","demo",p,"strict")[1]["missing"]
    for seq in range(2,40):
        pool.add("u",timed(cams[0],seq))
        assert pool.bytes <= 1024**2
