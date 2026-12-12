"""Paired full fixed rounds with rendered imagery, supplied masks and analytic depth."""

import asyncio
import json
from types import SimpleNamespace

import cv2
import numpy as np
from app.core.config import Settings
from app.schemas.vision import DetectedObject, BoundingBox
from app.services.space.space_service import SpaceService, worth_showing
from app.services.space.layout import arrange
from app.services.space.sync import FramePool
from app.services.vision_service import MockVisionService
from tests.test_fixed_map import PlaneDepth, scene
from tests.test_frame_pool import timed
from tests.test_calibration import K
from tests.test_rig import camera
from tests.test_landmarks import tabletop

TARGETS = np.array([[-0.17, 0.74, 0.12], [0.56, 0.74, 0.12]])


def render(profiles):
    frames, boxes = [], {}
    for image in tabletop():
        d = image.device_id
        gray = np.array(image.image.convert("L"))
        pose = np.array(profiles[d]["pose"]["c2w"])
        projection = K @ np.linalg.inv(pose)[:3]
        boxes[d] = []
        for target in TARGETS:
            corners = np.array(
                [
                    target + [x, 0, z]
                    for x, z in [
                        (-0.125, -0.09),
                        (0.125, -0.09),
                        (0.125, 0.09),
                        (-0.125, 0.09),
                    ]
                ]
            )
            pix = np.c_[corners, np.ones(4)] @ projection.T
            uv = np.int32(np.round(pix[:, :2] / pix[:, 2:]))
            mask = np.zeros_like(gray)
            cv2.fillConvexPoly(mask, uv, 1)
            cv2.polylines(gray, [uv], True, 10, 7)
            x, y, w, h = cv2.boundingRect(uv)
            box = BoundingBox(x=x / 1920, y=y / 1080, width=w / 1920, height=h / 1080)
            boxes[d].append(
                DetectedObject(
                    name="tablet",
                    confidence=0.9,
                    bounding_box=box,
                    mask=mask.astype(bool),
                )
            )
        frames.append(camera(d, gray))
    return frames, boxes


class NoisyPlane(PlaneDepth):
    def __init__(self, profiles, boxes):
        super().__init__(profiles)
        self.boxes = boxes
        self.random = np.random.default_rng(389)

    def infer(self, images):
        views = super().infer(images)
        for view, items in zip(views, self.boxes.values(), strict=True):
            for item in items:
                mask = cv2.resize(
                    item.mask.astype("uint8"),
                    view.depth.shape[::-1],
                    interpolation=cv2.INTER_NEAREST,
                )
                view.depth[mask > 0] *= 1 + self.random.uniform(-0.04, 0.04)
        return views


async def exercise(profiles, frames, boxes, enabled, n=12):
    cfg = Settings(_env_file=None, rig_multiview=enabled, rig_sync="strict")
    pool = FramePool(cfg)
    service = SpaceService(
        cfg,
        SimpleNamespace(rig_pool=pool),
        MockVisionService(),
        NoisyPlane(profiles, boxes),
    )
    service.switch_mode("synthetic", "demo", profiles)
    s = service._session("synthetic")

    async def known(_, cam):
        return boxes[cam.device_id]

    service._detect = known
    previous = {}
    err, vertical, steps, ms, counts, associations = [], [], [], [], [], []
    for i in range(n):
        for d, frame in enumerate(frames):
            pool.add("synthetic", timed(frame, i + 1, age=40 + d * 5, offset=d * 120))
        await service._round("synthetic", s)
        if s.status != "live":
            raise RuntimeError(s.message)
        ms.append(s.update_ms)
        associations.append(len(s.timing.get("geometry", {}).get("matches", [])))
        shown, _ = arrange([t for t in s.tracks if worth_showing(t)], s.layout)
        now = {}
        visible = [t for t in shown if t.visible and t.name == "tablet"]
        counts.append(len(visible))
        for index, target in enumerate(TARGETS):
            if not visible:
                break
            j = min(
                range(len(visible)),
                key=lambda j: np.linalg.norm(visible[j].position - target),
            )
            position = visible[j].position.copy()
            delta = position - target
            if np.linalg.norm(delta) > 0.25:
                continue
            visible.pop(j)
            now[index] = position
            err.append(float(np.linalg.norm(delta)))
            vertical.append(float(abs(delta[1])))
            if index in previous:
                steps.append(float(np.linalg.norm(position - previous[index])))
        previous = now
    return dict(
        groups=n,
        matched=len(err),
        coverage=len(err) / (2 * n),
        visible_counts=counts,
        geometric_matches=associations,
        mean_m=np.mean(err) if err else None,
        median_m=np.median(err) if err else None,
        p95_m=np.percentile(err, 95) if err else None,
        vertical_mae_m=np.mean(vertical) if err else None,
        extra_fraction=np.mean(np.array(counts) > 2),
        mean_step_m=np.mean(steps) if steps else None,
        mean_processing_ms=np.mean(ms),
    )


if __name__ == "__main__":
    cv2.setNumThreads(1)
    _, profiles = scene()
    frames, boxes = render(profiles)
    print(
        json.dumps(
            {
                mode: asyncio.run(exercise(profiles, frames, boxes, flag))
                for mode, flag in [("baseline", False), ("multiview", True)]
            },
            indent=2,
            allow_nan=False,
        )
    )
