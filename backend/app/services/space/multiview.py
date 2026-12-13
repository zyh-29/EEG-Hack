"""Fixed, rectified views only. All pixels here use the mapper's half-centre convention."""

from itertools import combinations
from collections import Counter
import numpy as np
import cv2

from app.services.space.objects import _combine, merge_sightings


def projection(view):
    return view.k @ np.linalg.inv(view.c2w)[:3]


def pair_matrices(a, b):
    transform = np.linalg.inv(b.c2w) @ a.c2w
    x, y, z = transform[:3, 3]
    essential = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]]) @ transform[:3, :3]
    return essential, np.linalg.inv(b.k).T @ essential @ np.linalg.inv(a.k)


def sampson(f, u, v):
    """First-order geometric residual in pixels (square root of Sampson distance)."""
    a, b = (np.c_[p, np.ones(len(p))] for p in (u, v))
    l, r = a @ f.T, b @ f
    denom = np.linalg.norm(np.c_[l[:, :2], r[:, :2]], axis=1)
    return np.divide(
        np.abs((l * b).sum(1)), denom, out=np.full(len(u), np.inf), where=denom > 1e-10
    )


def triangulate(views, pixels, limit=2.0, min_angle=2.0):
    """Pair hypotheses then robust point-only Gauss-Newton on consensus views."""
    uv = np.asarray(pixels, dtype=float)
    if len(views) < 2 or not np.isfinite(uv).all():
        return None
    p = np.array([projection(v) for v in views])
    rays = np.array(
        [
            v.c2w[:3, :3] @ np.linalg.solve(v.k, [*u, 1.0])
            for v, u in zip(views, uv, strict=True)
        ]
    )
    rays /= np.linalg.norm(rays, axis=1)[:, None]

    def evaluate(x):
        q = p @ np.r_[x, 1.0]
        z = q[:, 2]
        pred = q[:, :2] / np.maximum(z[:, None], 1e-8)
        err = pred - uv
        return z, pred, err, np.linalg.norm(err, axis=1)

    best = None
    for i, j in combinations(range(len(p)), 2):
        angle = np.degrees(np.arccos(np.clip(abs(rays[i] @ rays[j]), 0, 1)))
        if angle < min_angle:
            continue
        h = cv2.triangulatePoints(p[i], p[j], uv[i, :, None], uv[j, :, None]).ravel()
        if abs(h[3]) < 1e-9:
            continue
        x = h[:3] / h[3]
        z, _, _, dist = evaluate(x)
        keep = (z > 0.05) & (dist <= limit)
        if not (keep[i] and keep[j]):
            continue
        rank = (-keep.sum(), np.minimum(dist, limit).sum(), -angle)
        if best is None or rank < best[0]:
            best = rank, x, keep, angle
    if best is None:
        return None
    _, x, keep, angle = best
    ids = np.flatnonzero(keep)
    initial = float(np.sqrt(np.mean(evaluate(x)[3][keep] ** 2)))
    for _ in range(5):
        z, pred, err, dist = evaluate(x)
        jac = (p[:, :2, :3] - pred[:, :, None] * p[:, 2:3, :3])[keep] / z[
            keep, None, None
        ]
        w = 1 / np.sqrt(np.maximum(dist[keep], 1))
        delta, _, rank, _ = np.linalg.lstsq(
            (jac * w[:, None, None]).reshape(-1, 3),
            (-err[keep] * w[:, None]).ravel(),
            rcond=None,
        )
        if rank < 3:
            return None
        trial = x + delta
        depth, _, _, res = evaluate(trial)
        if (
            (depth[keep] <= 0.05).any()
            or res[keep].max() > limit
            or np.linalg.norm(res[keep]) >= np.linalg.norm(dist[keep])
        ):
            break
        x = trial
        if np.linalg.norm(delta) < 1e-6:
            break
    return x, dict(
        initial_px=initial,
        final_px=float(np.sqrt(np.mean(evaluate(x)[3][keep] ** 2))),
        angle_deg=float(angle),
        views=len(ids),
        rejected=len(p) - len(ids),
        indices=ids.tolist(),
    )


def features(a, b):
    """Distinctive SIFT matches with unique target and source pixel support."""
    (ka, da), (kb, db) = a.keypoints(), b.keypoints()
    if da is None or db is None or min(len(da), len(db)) < 2:
        return []
    matches = cv2.BFMatcher().knnMatch(da, db, k=2)
    pairs = [m for m, n in matches if m.distance < 0.75 * n.distance]
    if not pairs:
        return []
    u = ka[[m.queryIdx for m in pairs]] + 0.5
    v = kb[[m.trainIdx for m in pairs]] + 0.5
    good = sampson(pair_matrices(a, b)[1], u, v) < 1.5
    used = set()
    result = []
    for i in sorted(np.flatnonzero(good), key=lambda i: pairs[i].distance):
        pa, pb = tuple(u[i].astype(int)), tuple(v[i].astype(int))
        if (0, pa) in used or (1, pb) in used:
            continue
        used.update([(0, pa), (1, pb)])
        result.append((u[i], v[i]))
    return result


def depth_point(v, uv):
    x, y = map(int, uv)
    h, w = v.depth.shape
    if not (0 <= x < w and 0 <= y < h and v.solid()[y, x]):
        return None
    return (
        v.c2w[:3, 3] + v.c2w[:3, :3] @ np.linalg.solve(v.k, [*uv, 1.0]) * v.depth[y, x]
    )


def inside(v, box, u, mask):
    x, y = u / v.depth.shape[::-1]
    if mask is not None:
        h, w = mask.shape
        return 0 <= x < 1 and 0 <= y < 1 and mask[int(y * h), int(x * w)]
    return (
        0.06 < (x - box.x) / max(box.width, 1e-8) < 0.94
        and 0.06 < (y - box.y) / max(box.height, 1e-8) < 0.94
    )


def associate(observations, tracks, upper_ms, calibration_px, masks=None):
    """Constrained greedy edges. Shift depth estimates by matched surface errors.
    A surface feature itself is not an object centre. Preserve the estimated base height.
    """
    masks = masks or {}
    other = {}
    items = []
    for s, box, v in observations:
        if s.kind != "item":
            other.setdefault(id(v), []).append(s)
        else:
            items.append((s, box, v))
    seen = merge_sightings(list(other.values()))
    reasons = Counter()
    cache, edges = {}, []

    def prior(s):
        return min(
            (
                (np.linalg.norm(t.center - s.center), t.id)
                for t in tracks
                if t.name == s.name and t.visible
            ),
            default=(np.inf, None),
        )

    for i, j in combinations(range(len(items)), 2):
        a, ba, va = items[i]
        b, bb, vb = items[j]
        if va is vb or a.name != b.name:
            continue
        size = max(0.05, float(max(a.size.max(), b.size.max())))
        gap = np.linalg.norm(a.center - b.center)
        if gap > min(0.55, size + 0.18) or min(a.size.max(), b.size.max()) < 0.5 * size:
            reasons["size or distance"] += 1
            continue
        if (
            a.color is not None
            and b.color is not None
            and np.linalg.norm(np.asarray(a.color, float) - b.color) > 110
        ):
            reasons["appearance"] += 1
            continue
        if (
            a.identity_score
            and b.identity_score
            and min(a.identity_score, b.identity_score) < 0.5
        ):
            reasons["identity"] += 1
            continue
        key = id(va), id(vb)
        if key not in cache:
            cache[key] = features(va, vb)
        hits = []
        for u, v in cache[key]:
            if not (
                inside(va, ba, u, masks.get(id(ba)))
                and inside(vb, bb, v, masks.get(id(bb)))
            ):
                continue
            pa, pb = depth_point(va, u), depth_point(vb, v)
            if pa is None or pb is None:
                reasons["occlusion or depth edge"] += 1
                continue
            fit = triangulate([va, vb], [u, v])
            if fit is None:
                reasons["weak geometry"] += 1
                continue
            x, _ = fit
            if (
                max(np.linalg.norm(x - pa), np.linalg.norm(x - pb)) > 0.18
                or max(np.linalg.norm(x - a.center), np.linalg.norm(x - b.center))
                > 0.8 * size + 0.10
            ):
                reasons["depth conflict"] += 1
                continue
            hits.append((tuple(u), tuple(v)))
            if len(hits) == 16:
                break
        if len(hits) < 3:
            reasons["insufficient correspondences"] += 1
            continue
        da, ta = prior(a)
        db, tb = prior(b)
        prior_cost = (1 if ta != tb else -1) if max(da, db) < 0.1 else 0
        identity = min(a.identity_score or 0, b.identity_score or 0)
        edges.append((-len(hits) + gap / size + prior_cost - identity, i, j, hits))
    # No distinctive evidence anywhere for a label. Retain existing depth+size
    # assignment for it unless a measured conflict explicitly vetoed fusion.
    veto = any(
        reasons[k]
        for k in (
            "identity",
            "appearance",
            "depth conflict",
            "weak geometry",
            "occlusion or depth edge",
        )
    )
    fallback = set()
    if not veto:
        supported = {items[i][0].name for _, i, _, _ in edges}
        for name in sorted({s.name for s, _, _ in items} - supported):
            per_view = {}
            for i, (s, _, v) in enumerate(items):
                if s.name == name:
                    per_view.setdefault(id(v), []).append(s)
                    fallback.add(i)
            seen.extend(merge_sightings(list(per_view.values())))
            reasons["depth fallback"] += 1
    groups = [{i} for i in range(len(items))]
    linked = []
    for _, i, j, hits in sorted(edges):
        left, right = groups[i], groups[j]
        if len({id(items[n][2]) for n in left | right}) < len(left | right):
            reasons["one-to-one conflict"] += 1
            continue
        group = left | right
        for k in group:
            groups[k] = group
        linked.append((i, j, hits))
    reports = []
    for i, group in enumerate(groups):
        if i in fallback or i != min(group):
            continue
        if len(group) == 1:
            seen.append(items[i][0])
            continue
        # Link a third view only on an identical SIFT observation.
        chains = {}
        for a, b, hits in linked:
            if a not in group:
                continue
            for u, v in hits:
                chain = {**chains.get((a, u), {}), **chains.get((b, v), {}), a: u, b: v}
                if any(
                    (k, p) in chains
                    and any(chain.get(j) != q for j, q in chains[k, p].items())
                    for k, p in chain.items()
                ):
                    continue
                for k, p in chain.items():
                    chains[k, p] = chain
        corrections = {k: [] for k in group}
        fits = []
        for chain in {id(c): c for c in chains.values()}.values():
            ids = list(chain)
            fit = triangulate([items[k][2] for k in ids], list(chain.values()))
            if fit is None:
                continue
            x, stats = fit
            for n in stats["indices"]:
                k = ids[n]
                offset = x - depth_point(items[k][2], chain[k])
                if np.linalg.norm(offset) < 0.18:
                    corrections[k].append(offset)
            fits.append(stats)
        if any(len(c) < 3 for c in corrections.values()):
            reasons["unstable consensus"] += 1
            seen.extend(items[k][0] for k in group)
            continue
        merged = _combine([items[k][0] for k in group])
        correction = np.array([np.median(c, axis=0) for c in corrections.values()])
        merged.position[[0, 2]] += np.average(
            correction,
            axis=0,
            weights=[
                items[k][0].confidence / max(0.2, items[k][0].distance) ** 2
                for k in corrections
            ],
        )[[0, 2]]
        seen.append(merged)
        residual = float(np.median(np.linalg.norm(correction, axis=1)))

        def avg(key):
            return float(np.mean([f[key] for f in fits]))

        distance, track = prior(merged)
        score = (
            (len(group) / 3)
            * min(1, avg("angle_deg") / 10)
            * np.exp(
                -avg("final_px") / 2
                - residual / 0.18
                - calibration_px / 3
                - upper_ms / 200
            )
        )
        if track is not None:
            score *= np.exp(-min(distance, 0.3) / 0.3)
        merged.spatial_score = float(score)
        reports.append(
            dict(
                name=merged.name,
                cameras=sorted(merged.cameras),
                points=len(fits),
                views=len(group),
                initial_px=avg("initial_px"),
                final_px=avg("final_px"),
                angle_deg=avg("angle_deg"),
                rejected=sum(f["rejected"] for f in fits),
                depth_delta_m=residual,
                prior_track=track,
                score=float(score),
            )
        )
    return seen, dict(
        matches=reports,
        reasons=dict(reasons),
        unmatched=sum(len(g) == 1 for g in groups),
    )
