"""Private local snapshots only. No web routes, cloud writes or pickle files."""
from __future__ import annotations

import io
import json
import threading
import time
from pathlib import Path
from uuid import uuid4

import numpy as np

from app.core.config import BACKEND_ROOT
from app.schemas.vision import DetectedObject
from app.schemas.watch import FrameSource
from app.services.watch_service import LiveImage
from app.utils.image_processing import validate_image


class Recorder:
    def __init__(self, rounds: int, root=BACKEND_ROOT / "data" / "space-recordings"):
        self.directory = root / uuid4().hex
        self.limit = min(60, rounds)
        self.remaining = 512 * 1024**2
        self.count = 0
        self.lock = threading.Lock()

    def write(self, *args, **kwargs):
        with self.lock:
            self._write(*args, **kwargs)

    def _write(self, live, detections, cameras, placed, frame, tracks, layout, profiles=None, rejected=None):
        if self.count >= self.limit or not self.remaining:
            return
        data = {}
        meta = {
            "rejected": rejected, "profiles": profiles, "at": time.time(), "frames": [],
            "objects": [(t.name, t.position.tolist(), t.size.tolist()) for t in tracks],
            "supports": [(t.lo.tolist(), t.hi.tolist(), t.height) for t in layout.slabs],
            "heading": layout.heading,
            "world": [frame.scale, frame.rotation.tolist(), frame.translation.tolist()] if frame else None,
        }
        for i, (c, found, diag) in enumerate(zip(live, detections, cameras, strict=True)):
            data[f"image{i}"] = np.frombuffer(c.image.data, np.uint8)
            meta["frames"].append({
                "camera": diag.model_dump(mode="json"),
                "source": c.source.model_dump(mode="json") if c.source else None,
                "detections": [d.model_dump(mode="json") for d in found],
            })
            if p := placed.get(c.device_id):
                for key in ("depth", "conf", "k", "c2w"):
                    data[f"{key}{i}"] = getattr(p.view, key)
        buf = io.BytesIO()
        np.savez_compressed(buf, metadata=json.dumps(meta, allow_nan=False), **data)
        if buf.tell() > self.remaining:
            self.remaining = 0
            return
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        with (self.directory / f"{self.count:04}.npz").open("xb") as file:
            file.write(buf.getbuffer())
        self.remaining -= buf.tell()
        self.count += 1


def read_round(path: Path):
    live, detections = [], []
    with np.load(path, allow_pickle=False) as data:
        meta = json.loads(str(data["metadata"]))
        for i, row in enumerate(meta["frames"]):
            diag = row["camera"]
            raw = data[f"image{i}"].tobytes()
            source = FrameSource.model_validate(row["source"]) if row["source"] else None
            live.append(LiveImage(diag["device_id"], diag["name"], diag["location_name"],
                                  diag["sequence"], validate_image(raw, len(raw)), source))
            detections.append([DetectedObject.model_validate(d) for d in row["detections"]])
    return meta, live, detections
