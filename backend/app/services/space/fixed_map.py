"""Experimental board-anchored depth. Never run SLAM or reuse a stale scale."""
import time
from dataclasses import replace
from itertools import combinations

import cv2
import numpy as np

from app.services.space.calibration import (
    PRINTED_SIDE, SHIFT_ROUNDS, drift, grid_points, moved, resize_k, shifted, solve_pose,
)
from app.services.space.geometry import feature_matches, sample
from app.services.space.geometry_model import View
from app.services.space.mapper import Keyframe, Placement, SpaceMap, UpdateResult, people_mask
from app.services.space.rig import checked_lens, validate_group
from app.utils.image_processing import validate_image


def rectify(live, profiles, environment):
    """Feed exactly the same undistorted image to the detector and depth model."""
    validate_group(live, environment)
    corrected = []
    for c in live:
        if c.device_id not in profiles:
            raise ValueError("Station changed. Recalibrate this rig.")
        k, dist = checked_lens(c, profiles[c.device_id])
        image = cv2.imdecode(np.frombuffer(c.image.data, np.uint8), cv2.IMREAD_COLOR)
        raw = cv2.imencode(".jpg", cv2.undistort(image, k, dist),
                           [cv2.IMWRITE_JPEG_QUALITY, 96])[1].tobytes()
        corrected.append(replace(c, image=validate_image(raw, len(raw))))
    return corrected


def anchor(view: View, uv, input_size, height, c2w=None):
    """True optical-axis z from intersecting camera rays with the measured board.
    c2w: the pose the board was seen from this round, if it differs from view.c2w."""
    c2w = view.c2w if c2w is None else c2w
    h, w = view.depth.shape
    hull = cv2.convexHull(np.float32((uv + .5) * [w, h] / input_size - .5))
    mask = np.zeros((h, w), np.uint8)
    cv2.fillConvexPoly(mask, np.int32(np.round(hull)), 1)
    mask = cv2.erode(mask, np.ones((5, 5), np.uint8))
    y, x = np.where((mask > 0) & view.solid())
    rays = np.column_stack([x+.5, y+.5, np.ones_like(y)]) @ np.linalg.inv(view.k).T
    vertical = rays @ c2w[1, :3]
    good = vertical < -.02
    z = (height - c2w[1, 3]) / vertical[good]
    ratios = z / view.depth[y[good], x[good]]
    if len(ratios) < 35 or not np.isfinite(ratios).all():
        raise ValueError("Insufficient confident board depth. Bring the board closer.")
    scale = float(np.median(ratios))
    spread = float(np.median(np.abs(ratios/scale - 1)))
    if spread > .06:
        raise ValueError("Inconsistent board depths. Check occlusion and glare.")
    return scale, spread


def agreement(a, b):
    """Independent SIFT correspondences. Relative 3D residual, not a pose fit."""
    u, v = feature_matches(a, b)
    u, v = u+.5, v+.5
    if len(u) < 8:
        return None
    good = sample(a.solid(), *u.T) & sample(b.solid(), *v.T)
    pa = sample(a.points(), *u.T)
    pb = sample(b.points(), *v.T)
    # Ignore ambiguous descriptors off their calibrated epipolar line.
    baseline = b.c2w[:3, 3] - a.c2w[:3, 3]
    normal = np.cross(pa - a.c2w[:3, 3], baseline)
    direction = pb - b.c2w[:3, 3]
    denom = np.linalg.norm(normal, axis=1) * np.linalg.norm(direction, axis=1)
    good &= (denom > 1e-6) & (np.abs(np.sum(normal * direction, axis=1)) < .008 * denom)
    if good.sum() < 8:
        return None
    residual = np.linalg.norm(pa[good] - pb[good], axis=1)
    return float(np.median(residual / np.maximum(.1, np.linalg.norm(direction[good], axis=1))))


class FixedMap(SpaceMap):
    """Reuse only the mesh builder. Replace all three keyframes atomically."""
    def __init__(self, model, profiles):
        super().__init__(model, pieces=False)
        self.profiles = profiles
        self.metrics = {}
        self.sources = {}
        self.references = None
        self.shifts: dict[str, int] = {}  # rounds in a row each camera has looked moved
        self.notes: dict[str, str] = {}  # non-blocking: "slightly moved, calibration kept"

    def update(self, images):
        if {i.device_id for i in images} != self.profiles.keys() or len(images) != 3:
            raise ValueError("Waiting for all three calibrated cameras.")
        refs = self.references
        if refs:
            from app.services.space.landmarks import mask_for
            refs.load()
        anchors, masks, sources = {}, {}, {}
        for img in images:
            profile = self.profiles[img.device_id]
            lens, pose = profile["lens"], profile["pose"]
            k = resize_k(lens["k"], lens["resolution"], img.image.size)
            try:
                xyz, uv = grid_points(np.asarray(img.image.convert("L")), pose.get("board", {}).get("side", PRINTED_SIDE))
                current, error = solve_pose(xyz, uv, k, np.zeros(5), pose["height"])
            except ValueError as exc:
                if not refs or not refs.rows:
                    raise ValueError(f"{img.device_id}: {exc}") from exc
                uv, current, error = None, None, None
            # The calibrated pose holds. Only a big shift, round after round, means the camera was moved.
            # A round without the board neither adds to nor clears the count.
            if current is not None and not (refs and refs.rows):
                far = shifted(np.array(pose["c2w"]), current)
                self.shifts[img.device_id] = self.shifts.get(img.device_id, 0) + 1 if far else 0
                if self.shifts[img.device_id] >= SHIFT_ROUNDS:
                    raise ValueError(f"{img.device_id}: Camera or board moved. Recalibrate the shared board.")
            anchors[img.device_id] = (k, uv, pose, error, current)
        start = time.monotonic()
        predictions = self.model.infer([i.image for i in images])
        self.depth_ms = (time.monotonic() - start) * 1000
        placed, metrics, failures, notes = {}, {}, [], {}
        for img, raw in zip(images, predictions, strict=True):
            d = img.device_id
            k, uv, pose, error, current = anchors[d]
            h, w = raw.depth.shape
            if not np.isfinite(raw.depth).all() or np.median(raw.depth) <= 0:
                raise ValueError(f"{d}: invalid depth prediction.")
            view = View(raw.image, raw.depth, raw.conf, resize_k(k, img.image.size, (w, h), network=True),
                        np.array(pose["c2w"]), people_mask((h, w), img.people))
            sources[d] = "board verified"
            # Depth scale comes from the board as seen this round: if the camera sits slightly
            # off its calibration, the calibrated pose would bias the ray-board depths.
            live = current if current is not None and moved(view.c2w, current) else None
            if current is not None:
                notes[d] = drift(view.c2w, current, self.shifts.get(d, 0))
            if refs:
                view.c2w = refs.poses[d]
                masks[d] = mask_for(view, pose["height"], img.exclusions + img.people)
            if refs and refs.rows:
                try:
                    camera, scale, spread, error = refs.check(d, view, masks[d])
                    view.c2w = camera
                    sources[d] = "landmarks"
                    notes[d] = refs.status[d].get("reason")
                    if current is not None:
                        if shifted(camera, current):
                            raise ValueError(f"{d}: board and static background disagree. Check board position.")
                        live = current if moved(camera, current) else None
                        board_scale, board_mad = anchor(view, uv, img.image.size, pose["height"], live)
                        if abs(scale/board_scale - 1) > .05:
                            raise ValueError(f"{d}: board and background scales disagree.")
                        scale, spread = board_scale, board_mad
                        sources[d] = "board + landmarks"
                except ValueError as exc:
                    failures.append(str(exc))
                    continue
            else:
                scale, spread = anchor(view, uv, img.image.size, pose["height"], live)
            prior = self.metrics.get(d, {}).get("depth_scale")
            metrics[d] = dict(depth_scale=scale, scale_mad=spread, pose_error_px=error,
                              scale_change=scale/prior - 1 if prior else None)
            placed[d] = Placement(view.moved(view.c2w, scale), None)
        if failures:
            raise ValueError(" · ".join(failures))
        for a, b in combinations(placed, 2):
            residual = agreement(placed[a].view, placed[b].view)
            if residual is None:
                continue
            if residual > .15:
                raise ValueError(f"{a} / {b}: cross-view depth mismatch ({residual:.0%}). Check calibration.")
            for d, other in ((a, b), (b, a)):
                placed[d].matched_with.add(other)
                metrics[d]["cross_error"] = max(metrics[d].get("cross_error", 0.), residual)
        if refs and not refs.rows:
            refs.learn({d:p.view for d,p in placed.items()}, masks)
        self.sources = sources
        self.notes = {d: n for d, n in notes.items() if n}
        self.metrics = metrics
        now = self.clock()
        self.keyframes = [Keyframe(d, p.view, now) for d, p in placed.items()]
        return UpdateResult(placed, True)
