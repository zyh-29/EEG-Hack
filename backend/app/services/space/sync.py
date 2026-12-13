"""Compressed frame references. Watch admission and selection run without awaits on one event loop."""
from collections import deque
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from itertools import combinations, product
import time
from uuid import uuid4


class FramePool:
    def __init__(self, settings):
        self.cfg = settings
        self.queues = {}
        self.drops = {}
        self.bytes = 0
        self.versions = {}
        self.uploads = {}

    def _pop(self, key, dropped=True):
        _, frame = self.queues[key].popleft()
        self.bytes -= len(frame.image.data)
        if dropped:
            self.drops[key] = self.drops.get(key, 0) + 1

    def forget(self, user, device):
        key = user, device
        for _, frame in self.queues.pop(key, ()):
            self.bytes -= len(frame.image.data)
        self.drops.pop(key, None)
        self.versions.pop(key, None)
        self.uploads.pop(key, None)

    def bind(self, user, profiles):
        for d, profile in profiles.items():
            key = user, d
            if self.versions.get(key) != profile["version"]:
                self.forget(user, d)
                self.versions[key] = profile["version"]

    def expire(self, now):
        for key, q in self.queues.items():
            while q and (now-q[0][0])*1000 > self.cfg.rig_max_age_ms:
                self._pop(key)

    def add(self, user, frame):
        key = user, frame.device_id
        now = time.monotonic()
        self.expire(now)
        q = self.queues.setdefault(key, deque())
        if q:
            last = q[-1][1]
            def fingerprint(c):
                s = c.source
                return (s.environment_id, s.capture_session_id, s.camera_role, s.rig_config,
                        s.screen_angle_deg, s.frame_width, s.frame_height)
            if fingerprint(last) != fingerprint(frame):
                while q:
                    self._pop(key)
            elif last.seq >= frame.seq:
                self.drops[key] = self.drops.get(key, 0)+1
                return
        self.uploads.setdefault(key, deque(maxlen=120)).append((now, len(frame.image.data)))
        q.append((now, frame))
        self.bytes += len(frame.image.data)
        if len(q) > self.cfg.rig_capacity:
            self._pop(key)
        while self.bytes > self.cfg.rig_buffer_mb * 1024**2:
            oldest = min((k for k in self.queues if self.queues[k]), key=lambda k: self.queues[k][0][0])
            self._pop(oldest)

    def select(self, user, env, profiles, mode):
        self.expire(time.monotonic())
        now = datetime.now(UTC).timestamp()*1000
        pools, diag = [], {}
        for d, profile in sorted(profiles.items(), key=lambda pair: pair[1]["config"]["role"]):
            key = user, d
            q = self.queues.get(key, ())
            frames = []
            for _, c in q:
                src = c.source
                if src.environment_id != env or self.versions.get(key) != profile["version"]:
                    continue
                rec = src.received_at.timestamp()*1000
                if now-rec > self.cfg.rig_max_age_ms:
                    continue
                capture = uncertainty = None
                if (src.captured_at and src.clock_offset_ms is not None and src.clock_uncertainty_ms is not None
                        and src.clock_rtt_ms is not None and src.capture_session_id and src.frame_sequence is not None):
                    capture = (src.captured_at + timedelta(milliseconds=src.clock_offset_ms)).timestamp()*1000
                    uncertainty = max(src.clock_uncertainty_ms, src.clock_rtt_ms/2)
                    if capture-rec > uncertainty or now-capture > self.cfg.rig_max_age_ms:
                        continue
                frames.append((c, rec, capture, uncertainty))
            pools.append(frames)
            diag[d] = dict(role=profile["config"]["role"], count=len(q), eligible=len(frames),
                           bytes=sum(len(c.image.data) for _, c in q), dropped=self.drops.get(key, 0))
        # Trailing 10 s of accepted analysis payload, excluding preview and HTTP overhead.
        cutoff = time.monotonic()-10
        rate = sum(n for d in profiles for t,n in self.uploads.get((user,d),()) if t>=cutoff)/10
        info = dict(upload_Bps=rate, mode=mode, buffers=diag, capacity=self.cfg.rig_capacity,
                    missing=[v["role"] for v in diag.values() if not v["eligible"]])
        if len(pools) != 3 or info["missing"]:
            return [], info
        best = None
        for trio in product(*pools):
            frames, receipts, captures, uncertainties = zip(*trio)
            known = None not in captures
            skew = max(captures)-min(captures) if known else None
            arrival = max(receipts)-min(receipts)
            bound = max(abs(a[2]-b[2])+a[3]+b[3] for a,b in combinations(trio,2)) if known else None
            threshold = self.cfg.rig_good_ms if mode == "strict" else self.cfg.rig_degraded_ms
            allowed = bound <= threshold if known else mode == "best" and arrival <= threshold
            rank = (not allowed, not known, skew if known else arrival, -min(receipts))
            if best is None or rank < best[0]:
                best = rank, trio, skew, arrival, bound
        rank, trio, skew, arrival, bound = best
        quality = ("unknown" if skew is None else "excellent" if skew <= self.cfg.rig_excellent_ms else
                   "good" if skew <= self.cfg.rig_good_ms else "degraded" if skew <= self.cfg.rig_degraded_ms
                   else "unsynchronized")
        info.update(quality=quality, capture_skew_ms=skew, receipt_skew_ms=arrival, upper_ms=bound)
        if rank[0]:
            info["warning"] = "Clock estimate unavailable or skew over limit. Waiting for a closer group."
            return [], info
        group = uuid4().hex
        info.update(group_id=group, frames={})
        chosen = []
        for c, rec, capture, uncertainty in trio:
            key = user, c.device_id
            s = c.source.model_copy(update={"group_id":group})
            info["frames"][c.device_id] = dict(session=s.capture_session_id, seq=s.frame_sequence,
                server_seq=c.seq, received=s.received_at.isoformat(), captured=s.captured_at.isoformat() if s.captured_at else None,
                age_ms=now-(capture if capture is not None else rec), transport_ms=rec-capture if capture is not None else None,
                offset_ms=s.clock_offset_ms, uncertainty_ms=uncertainty, rtt_ms=s.clock_rtt_ms,
                version=profiles[c.device_id]["version"], role=s.camera_role, size=[s.frame_width,s.frame_height],
                optics=s.rig_config, bytes=len(c.image.data))
            chosen.append(replace(c, source=s))
            while self.queues[key] and self.queues[key][0][1].seq <= c.seq:
                self._pop(key, dropped=self.queues[key][0][1].seq != c.seq)
        if skew is None:
            info["warning"] = "Receipt time only. Capture skew unknown. Use a stationary scene."
        return chosen, info
