"""Experimental fixed-camera runtime. Keep immutable reference geometry separate from live poses."""

from itertools import combinations
import cv2
import numpy as np

from app.services.space.calibration import drift, moved, rotation_angle, shifted
from app.services.space.mapper import people_mask
from app.services.space.multiview import features, projection, triangulate, depth_point

MAX_POINTS = 120
MIN_POINTS = 20


def mask_for(view, height, boxes):
    # Exclude the entire A3 print with extra clearance even when only part is detected.
    mask = people_mask(view.depth.shape, boxes).astype("uint8")
    corners = np.array(
        [
            [x, height, z, 1]
            for x, z in [(-0.05, -0.05), (0.44, -0.05), (0.44, 0.31), (-0.05, 0.31)]
        ]
    )
    q = corners @ projection(view).T
    if np.all(q[:, 2] > 0.05):
        cv2.fillConvexPoly(mask, np.int32(q[:, :2] / q[:, 2:]), 1)
    return mask


def clear(mask, uv):
    x, y = map(int, uv)
    return 0 <= x < mask.shape[1] and 0 <= y < mask.shape[0] and not mask[y, x]


def gather(views, masks):
    points = {d: {} for d in views}
    desc = {}
    for d, v in views.items():
        kp, rows = v.keypoints()
        desc[d] = (
            {tuple(k + 0.5): row for k, row in zip(kp, rows)}
            if rows is not None
            else {}
        )
    for a, b in combinations(views, 2):
        va, vb = views[a], views[b]
        for u, v in features(va, vb):
            if not clear(masks[a], u) or not clear(masks[b], v):
                continue
            pa, pb = depth_point(va, u), depth_point(vb, v)
            if pa is None or pb is None:
                continue
            fit = triangulate([va, vb], [u, v], limit=1.25, min_angle=5.0)
            if not fit:
                continue
            x, _ = fit
            if max(np.linalg.norm(x - pa), np.linalg.norm(x - pb)) > 0.12:
                continue
            for d, p in ((a, u), (b, v)):
                cell = tuple((p / 10).astype(int))
                if len(points[d]) < MAX_POINTS:
                    points[d].setdefault(
                        cell, [x.tolist(), desc[d][tuple(p)].astype(int).tolist()]
                    )
            if min(len(points[a]), len(points[b])) >= MAX_POINTS:
                break
    return {d: list(p.values()) for d, p in points.items()}


def estimate(view, rows, mask, stable=None):
    """Use disjoint feature sets for pose fitting and validation. Refit metric depth every round."""
    kp, desc = view.keypoints()
    if desc is None or len(desc) < 2 or len(rows) < MIN_POINTS:
        raise ValueError("too few static landmarks")
    candidates = cv2.BFMatcher().knnMatch(np.float32([r[1] for r in rows]), desc, k=2)
    pairs = {}
    for m, n in candidates:
        p = kp[m.trainIdx] + 0.5
        if (
            m.distance < 0.72 * n.distance
            and clear(mask, p)
            and view.solid()[int(p[1]), int(p[0])]
        ):
            pairs.setdefault(tuple(p), rows[m.queryIdx][0])
    if len(pairs) < MIN_POINTS:
        raise ValueError("landmarks occluded or lighting changed")
    uv, world = np.array(list(pairs)), np.array(list(pairs.values()), float)
    check = np.arange(len(uv)) % 4 == 0
    ok, r, t, indices = cv2.solvePnPRansac(
        world[~check],
        uv[~check],
        view.k,
        None,
        iterationsCount=150,
        reprojectionError=2.0,
        confidence=0.999,
        flags=cv2.SOLVEPNP_EPNP,
    )
    if not ok or indices is None or len(indices) < max(12, 0.7 * (~check).sum()):
        raise ValueError("weak background pose")
    train = np.flatnonzero(~check)[indices.ravel()]
    r, t = cv2.solvePnPRefineLM(world[train], uv[train], view.k, None, r, t)
    w2c = np.eye(4)
    w2c[:3, :3], w2c[:3, 3] = cv2.Rodrigues(r)[0], t.ravel()
    pose = np.linalg.inv(w2c)
    q = (world @ w2c[:3, :3].T + t.ravel()) @ view.k.T
    err = np.linalg.norm(q[:, :2] / np.maximum(0.01, q[:, 2:]) - uv, axis=1)
    good = (err <= 2.0) & (q[:, 2] > 0.05)
    # Widely distributed non-collinear support. Pose recovery also needs depth diversity.
    extent = cv2.contourArea(cv2.convexHull(np.float32(uv[good]))) if good.any() else 0
    if extent < 0.06 * view.depth.size or good[check].mean() < 0.8 or good.sum() < 16:
        raise ValueError("held-out pose validation failed")
    u, v = uv[good].astype(int).T
    ratios = q[good, 2] / view.depth[v, u]
    scale = float(np.median(ratios))
    mad = float(np.median(np.abs(ratios / scale - 1)))
    if (
        not np.isfinite(scale)
        or scale <= 0
        or mad > 0.05
        or np.mean(np.abs(ratios / scale - 1) < 0.10) < 0.75
    ):
        raise ValueError("inconsistent landmark scale")
    if stable is not None:
        accepted = {tuple(x) for x in world[good]}
        stable.extend(row for row in rows if tuple(row[0]) in accepted)
        if len(stable) < MIN_POINTS:
            raise ValueError("insufficient repeatable landmarks")
    relief = np.linalg.svd(world[good] - world[good].mean(0), compute_uv=False)[
        -1
    ] / np.sqrt(good.sum())
    return (
        pose,
        scale,
        mad,
        float(np.sqrt(np.mean(err[good] ** 2))),
        dict(
            inliers=int(good.sum()),
            held_out=int((check & good).sum()),
            relief_m=float(relief),
            scale_mad=mad,
            scale=scale,
            held_out_px=float(np.median(err[check])),
        ),
    )


class References:
    def __init__(self, profiles, repo=None, user=None, env=None):
        self.scope = (user, env)
        self.repo = repo
        self.version = {d: p["version"] for d, p in profiles.items()}
        self.poses = {d: np.array(p["pose"]["c2w"], float) for d, p in profiles.items()}
        self.initial = dict(self.poses)
        self.rows = {}
        self.pending = {}
        self.loaded = False
        self.status = {d: dict(state="Establishing references") for d in profiles}
        self.moves = {}
        self.lost = {}

    def load(self):
        if not self.loaded and self.repo:
            snap = self.repo.references(*self.scope)
            if snap.get("schema") == 1 and snap.get("versions") == self.version:
                self.rows = snap["points"]
        self.loaded = True

    def learn(self, views, masks):
        if self.rows:
            return
        if self.pending:
            try:
                for d, v in views.items():
                    stable = []
                    pose, scale, _, _, _ = estimate(
                        v, self.pending[d], masks[d], stable
                    )
                    self.pending[d] = stable
                    if moved(self.poses[d], pose) or abs(scale - 1) > 0.05:
                        raise ValueError("unstable background")
            except (ValueError, cv2.error):
                self.pending = {}
            else:
                if self.repo:
                    self.repo.save_references(
                        *self.scope,
                        dict(schema=1, versions=self.version, points=self.pending),
                    )
                self.rows, self.pending = self.pending, {}
                self.status = {
                    d: dict(state="Stable · ready for board removal", points=len(p))
                    for d, p in self.rows.items()
                }
                return
        candidate = gather(views, masks)
        if all(len(p) >= MIN_POINTS for p in candidate.values()):
            self.pending = candidate
        self.status = {
            d: dict(state="Keep board visible · learning background", points=len(p))
            for d, p in candidate.items()
        }

    def check(self, d, view, mask):
        try:
            pose, scale, mad, err, info = estimate(view, self.rows[d], mask)
        except (ValueError, cv2.error, np.linalg.LinAlgError) as exc:
            self.moves.pop(d, None)
            self.lost[d] = self.lost.get(d, 0) + 1
            state = "Degraded" if self.lost[d] < 4 else "Recalibration required"
            self.status[d] = dict(state=state, reason=str(exc))
            raise ValueError(f"{d} · {state} · restore background visibility") from exc
        self.lost[d] = 0
        prev = self.poses[d]
        info.update(
            translation_m=float(np.linalg.norm(pose[:3, 3] - prev[:3, 3])),
            rotation_deg=float(rotation_angle(prev[:3, :3].T @ pose[:3, :3])),
        )
        if shifted(prev, pose):  # smaller differences are noise: the calibrated pose stays
            last, n = self.moves.get(d, (pose, 0))
            n = (
                n + 1
                if np.linalg.norm(last[:3, 3] - pose[:3, 3]) < 0.025
                and rotation_angle(last[:3, :3].T @ pose[:3, :3]) < 0.7
                else 1
            )
            self.moves[d] = pose, n
            if n < 3 or info["relief_m"] < 0.035 or info["held_out_px"] > 1.25:
                state = (
                    "Suspected movement"
                    if n == 1
                    else "Calibration invalid"
                    if n == 2
                    else "Recalibration required"
                )
                self.status[d] = dict(state=state, **info)
                raise ValueError(f"{d} · {state}")
            self.poses[d] = pose
        self.moves.pop(d, None)
        self.status[d] = dict(
            state="Stable · recovered (session only)"
            if moved(self.initial[d], self.poses[d])
            else "Stable",
            **info,
        )
        # Non-blocking: shown next to the state, the pose above stays as it was.
        if note := drift(self.poses[d], pose):
            self.status[d]["reason"] = note
        return self.poses[d], scale, mad, err
