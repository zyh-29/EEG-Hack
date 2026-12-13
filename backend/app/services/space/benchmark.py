"""Per-session numeric measurements. Do not serialize detections, pixels or model embeddings."""

from __future__ import annotations

import csv
from copy import deepcopy
from datetime import UTC, datetime
from functools import lru_cache
import io
import json
import math
import os
from statistics import mean
import subprocess
from uuid import uuid4

import numpy as np

from app.core.config import BACKEND_ROOT

PAIRS = ("AB", "AC", "BC")
LIMIT = 2400


def measure(profiles, truth):
    if any(k not in PAIRS or not math.isfinite(v) or v <= 0 for k, v in truth.items()):
        raise ValueError(
            "Tape measurements must be positive finite meters for AB, AC or BC."
        )
    centers = {}
    for profile in profiles.values():
        pose = profile["pose"]
        role = profile["config"]["role"][-1].upper()
        # c2w is the inverse of [R|t]. Its translation already equals -R.T @ t.
        centers[role] = np.asarray(pose["c2w"])[:3, 3]
    rows, errors = {}, []
    for pair in PAIRS:
        a, b = pair
        distance = float(np.linalg.norm(centers[a] - centers[b]))
        tape = truth.get(pair)
        error = distance - tape if tape else None
        if tape:
            errors.append(abs(error))
        rows[pair] = dict(
            m=distance,
            cm=100 * distance,
            measured_m=tape,
            signed_m=error,
            abs_m=abs(error) if tape else None,
            relative_pct=100 * abs(error) / tape if tape else None,
        )
    return dict(
        pairs=rows,
        n=len(errors),
        mae_m=mean(errors) if errors else None,
        rmse_m=math.sqrt(mean(x * x for x in errors)) if errors else None,
        max_m=max(errors, default=None),
    )


@lru_cache
def revision():
    try:
        return subprocess.check_output(
            ["git", "rev-parse", "HEAD"],
            cwd=BACKEND_ROOT,
            stderr=subprocess.DEVNULL,
            timeout=1,
            text=True,
        ).strip()
    except (OSError, subprocess.SubprocessError):
        return os.getenv("VERCEL_GIT_COMMIT_SHA")


def stamp():
    return datetime.now(UTC).isoformat()


class Experiment:
    def __init__(self, session, settings, truth, item=None, point=None):
        self.rows = []
        self.end = None
        self.item, self.point = item, point
        profiles = session.map.profiles
        self.meta = dict(
            schema="recall.benchmark/1",
            experiment_id=uuid4().hex,
            sha=revision(),
            started=stamp(),
            environment=session.environment,
            distances=measure(profiles, truth),
            item=item,
            expected_base_m=point,
            cameras={
                d: {k: p[k] for k in ("version", "config", "lens", "pose")}
                for d, p in profiles.items()
            },
            sync_mode=session.sync_mode,
            config={k: v for k, v in vars(settings).items() if k.startswith("rig_")},
        )
        self.previous = None
        self.last_failure = None

    def sample(self, s, failure=None):
        if self.end:
            return
        if failure and failure == self.last_failure:
            return
        self.last_failure = failure
        timing = deepcopy(s.timing)
        if failure and timing.get("rejected"):
            timing = timing["rejected"]
        row = dict(
            at=stamp(),
            status=s.status,
            warning=failure or timing.get("warning"),
            timing=timing,
            map_version=s.map_version,
            elapsed_ms=None if failure else s.update_ms,
            map_ms=None if failure else s.map_ms,
            supports_m=[float(t.height) for t in s.layout.slabs],
            placed=sum(c.placed for c in s.cameras),
            triangles=s.triangles.copy(),
            geometry={} if failure else deepcopy(s.map.metrics),
            step_m=None,
            error_m=None,
            duplicate=None,
            visible_count=None,
            position=None,
        )
        if not failure and self.item and not timing.get("performance", {}).get("reused"):
            from app.services.space.layout import arrange
            from app.services.space.space_service import worth_showing

            shown, _ = arrange([t for t in s.tracks if worth_showing(t)], s.layout)
            matches = [t for t in shown if t.name == self.item and t.visible]
            row.update(visible_count=len(matches), duplicate=len(matches) > 1)
            if len(matches) == 1:
                pos = np.asarray(matches[0].position)
                row.update(position=pos.tolist(), track=matches[0].id)
                if self.previous is not None:
                    row["step_m"] = float(np.linalg.norm(pos - self.previous))
                self.previous = pos.copy()
                if self.point is not None:
                    row["error_m"] = float(np.linalg.norm(pos - self.point))
                    row["vertical_error_m"] = float(pos[1] - self.point[1])
        self.rows.append(row)
        if len(self.rows) >= LIMIT:
            self.end = stamp()

    def summary(self):
        steps = [r["step_m"] for r in self.rows if r["step_m"] is not None]
        seen = [r["duplicate"] for r in self.rows if r["visible_count"]]
        errors = [r["error_m"] for r in self.rows if r["error_m"] is not None]
        return dict(
            **self.meta,
            ended=self.end,
            samples=len(self.rows),
            limit=LIMIT,
            mean_step_m=mean(steps) if steps else None,
            duplicate_rate=mean(seen) if seen else None,
            mean_error_m=mean(errors) if errors else None,
            measured_objects=len(errors),
        )

    def export(self, fmt):
        meta = self.summary()
        if fmt == "json":
            return json.dumps(dict(meta, rounds=self.rows), allow_nan=False)
        out = io.StringIO()
        writer = csv.writer(out)
        writer.writerow(
            [
                "schema",
                "experiment_id",
                "sha",
                "at",
                "status",
                "elapsed_ms",
                "step_m",
                "error_m",
                "duplicate",
                "metadata_json",
                "round_json",
            ]
        )
        for r in self.rows or [{}]:
            writer.writerow(
                [
                    meta["schema"],
                    meta["experiment_id"],
                    meta["sha"],
                    *(
                        r.get(k)
                        for k in (
                            "at",
                            "status",
                            "elapsed_ms",
                            "step_m",
                            "error_m",
                            "duplicate",
                        )
                    ),
                    json.dumps(meta, allow_nan=False),
                    json.dumps(r, allow_nan=False),
                ]
            )
        return out.getvalue()
