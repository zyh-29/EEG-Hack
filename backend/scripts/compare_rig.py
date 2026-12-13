"""Paired synthetic observations at the association boundary. No neural inference."""

import json
from time import perf_counter
import numpy as np
from app.schemas.observations import BoundingBox
from app.services.space.geometry_model import View
from app.services.space.objects import Sighting, refine_centers, merge_sightings
from app.services.space.multiview import projection, associate

truth = np.array([[-0.24, 0.74, -2], [0.24, 0.74, -2]])


def project(v, x):
    q = projection(v) @ np.r_[x, 1.0]
    return q[:2] / q[2]


def fixture(seed, texture=True):
    rng = np.random.default_rng(seed)
    desc = rng.normal(size=(16, 128)).astype(np.float32)
    points = np.array(
        [
            x + [dx, dy, 0]
            for x in truth
            for dx in (-0.09, -0.03, 0.03, 0.09)
            for dy in (0.03, 0.08)
        ]
    )
    obs = []
    for i, eye in enumerate([-0.45, 0, 0.46]):
        pose = np.diag([1.0, -1.0, -1.0, 1.0])
        pose[:3, 3] = [eye, 0.8, 0]
        bias = rng.uniform(-0.14, 0.14)
        view = View(
            np.zeros((300, 480, 3), np.uint8),
            np.full((300, 480), 2 + bias),
            np.ones((300, 480)),
            np.array([[420.0, 0, 240], [0, 420.0, 150], [0, 0, 1]]),
            pose,
        )
        uv = np.array([project(view, x) for x in points]) + rng.normal(
            0, 0.23, (len(points), 2)
        )
        view._cache["sift"] = (uv - 0.5, desc.copy() if texture else None)
        for x in truth:
            p = x + (x - pose[:3, 3]) * bias / 2 + rng.normal(0, 0.009, 3)
            s = Sighting(
                "laptop", 0.8, p, np.array([0.31, 0.11, 0.2]), 0.0, 2.0, {str(i)}
            )
            u, v = project(view, x + [0, 0.055, 0])
            box = BoundingBox(
                x=(u - 34) / 480, y=(v - 14) / 300, width=68 / 480, height=28 / 300
            )
            obs.append((s, box, view))
    return obs


def run(improved, count=60, texture=True):
    errors, steps, times, counts = [], [], [], []
    prev = {}
    for seed in range(count):
        obs = fixture(seed, texture)
        start = perf_counter()
        if improved:
            seen, _ = associate(obs, [], 32.0, 0.4)
        else:
            refine_centers(obs)
            seen = merge_sightings(
                [[s for s, _, _ in obs if str(i) in s.cameras] for i in range(3)]
            )
        times.append(1000 * (perf_counter() - start))
        now = {}
        for s in seen:
            d = np.linalg.norm(truth - s.position, axis=1)
            k = int(d.argmin())
            if d[k] < 0.25 and (
                k not in now or d[k] < np.linalg.norm(now[k] - truth[k])
            ):
                now[k] = s.position
        for k, p in now.items():
            errors.append(float(np.linalg.norm(p - truth[k])))
            if k in prev:
                steps.append(float(np.linalg.norm(p - prev[k])))
        counts.append(len(seen) > len(truth))
        prev = now
    return dict(
        n=count,
        matched=len(errors),
        mean_m=np.mean(errors),
        median_m=np.median(errors),
        p95_m=np.percentile(errors, 95),
        extra_fraction=np.mean(counts),
        step_m=np.mean(steps),
        coverage=len(errors) / (count * len(truth)),
        mean_association_ms=np.mean(times),
    )


if __name__ == "__main__":
    print(
        json.dumps(
            {
                case: {
                    "baseline": run(False, texture=tex),
                    "multiview": run(True, texture=tex),
                }
                for case, tex in [("paired", True), ("no_texture", False)]
            },
            indent=2,
        )
    )
