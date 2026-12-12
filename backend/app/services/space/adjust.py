"""Loop closing: make all keyframes of a room agree with each other.

Keyframes are placed one after the other, each relative to earlier ones, so
small errors add up: after one lap around a room the first wall would appear a
second time, a meter off. Links say where the same physical points lie in two
keyframes' own camera axes; `adjust` then shifts, turns and scales all keyframes
together until linked points coincide, spreading the error over the lap.

Links come from network passes that solved two keyframes together
(`solved_link`) and from the measurement that placed each new keyframe (`tie`).
`link` builds one from feature matches alone; on TUM freiburg1_room its points
(from network depth) gave worse relative turns (median 6 deg) than the network's
own poses (2 deg), so the map doesn't use it, but it stays as a check.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from app.services.space.geometry import (
    Similarity,
    feature_matches,
    fit_similarity_robust,
    rotation_angle,
    sample,
    unproject,
)
from app.services.space.geometry_model import View

MIN_LINK_POINTS = 14
MAX_LINK_POINTS = 60
MAX_LINK_ERROR = 0.08  # fraction of range within which matched points must agree
MAX_LINK_TURN = 30.0  # degrees a link may disagree with the map about how two cameras are turned
ROUNDS = 14
ALONG_RAY = 0.3  # weight of errors along the line of sight (depth) vs sideways


@dataclass
class Link:
    """The same physical points seen by two views, in each camera's own axes."""

    a: np.ndarray  # (n, 3)
    b: np.ndarray
    weight: float = 1.0


def link(a: View, b: View) -> Link | None:
    """Points both views see, if enough of them fit one rigid motion.

    Repeated things (two identical monitors, a row of chairs) give feature
    matches between unrelated places. Three filters stop them: the pixels must
    fit one camera motion (fundamental matrix, independent of the depth network),
    their 3D points one similarity, and that similarity must turn the cameras
    roughly as the map does. On TUM freiburg1_room the first two still let 8 of
    116 links through that were 40-180 deg off; with the third, 0 of 105 were
    more than 25 deg off."""
    import cv2

    xa, xb = feature_matches(a, b)
    if len(xa) < MIN_LINK_POINTS:
        return None
    _, inliers = cv2.findFundamentalMat(xa, xb, cv2.FM_RANSAC, 2.5, 0.999)
    if inliers is None:
        return None
    use = inliers[:, 0].astype(bool)
    use &= sample(a.solid(), xa[:, 0], xa[:, 1]) & sample(b.solid(), xb[:, 0], xb[:, 1])
    if use.sum() < MIN_LINK_POINTS:
        return None
    eye = np.eye(4)
    pa = sample(unproject(a.depth, a.k, eye), xa[use, 0], xa[use, 1])
    pb = sample(unproject(b.depth, b.k, eye), xb[use, 0], xb[use, 1])
    good = consistent(pa, pb)
    if good.sum() < MIN_LINK_POINTS:
        return None
    # Drift bends a lap by a few degrees, not by half a turn: a link that would
    # turn one camera far from where the map has it is a coincidence.
    fit, _ = fit_similarity_robust(pa[good], pb[good], np.linalg.norm(pb[good], axis=1))
    if rotation_angle(fit.rotation.T @ b.c2w[:3, :3].T @ a.c2w[:3, :3]) > MAX_LINK_TURN:
        return None
    pick = np.flatnonzero(good)
    if len(pick) > MAX_LINK_POINTS:
        pick = pick[np.linspace(0, len(pick) - 1, MAX_LINK_POINTS).astype(int)]
    return Link(pa[pick], pb[pick])


def consistent(pa: np.ndarray, pb: np.ndarray, tries: int = 300) -> np.ndarray:
    """Matches that agree on one similarity between the two cameras (RANSAC)."""
    rng = np.random.default_rng(0)
    reach = np.linalg.norm(pb, axis=1)
    pick = np.argsort(rng.random((tries, len(pa))), axis=1)[:, :4]
    a, b = pa[pick], pb[pick]
    ca, cb = a.mean(1, keepdims=True), b.mean(1, keepdims=True)
    u, _, vt = np.linalg.svd(np.einsum("nki,nkj->nij", b - cb, a - ca))
    flip = np.ones((tries, 3))
    flip[:, 2] = np.sign(np.linalg.det(u @ vt))
    r = np.einsum("nij,nj,njk->nik", u, flip, vt)
    s = np.sqrt(((b - cb) ** 2).sum((1, 2)) / np.maximum(((a - ca) ** 2).sum((1, 2)), 1e-12))
    t = cb[:, 0] - s[:, None] * np.einsum("nij,nj->ni", r, ca[:, 0])
    moved = s[:, None, None] * np.einsum("nij,mj->nmi", r, pa) + t[:, None]
    near = np.linalg.norm(moved - pb, axis=2) < MAX_LINK_ERROR * reach
    near &= ((s > 0.4) & (s < 2.5))[:, None]
    best = near[int(np.argmax(near.sum(1)))]
    if best.sum() < 6:
        return best
    fit, _ = fit_similarity_robust(pa[best], pb[best], reach[best])
    return np.linalg.norm(fit.points(pa) - pb, axis=1) < MAX_LINK_ERROR * reach


def solved_link(a: View, solved_a: View, b: View, solved_b: View) -> Link:
    """Two keyframes as one network pass saw them together.

    `a` and `b` are the stored keyframes, `solved_a`/`solved_b` the same images
    from a pass (any common frame and scale). Same pixels, so each pass view
    differs from its keyframe only by depth units. Check first that the pair
    really shares a view (`match_evidence` on the solved views): for unrelated
    pictures the network still returns some pose."""
    pixels = _grid(a)
    pa = unproject(a.depth, a.k, np.eye(4))[pixels]
    world = unproject(solved_a.depth, solved_a.k, solved_a.c2w)[pixels]
    pb = (world - solved_b.c2w[:3, 3]) @ solved_b.c2w[:3, :3]
    return Link(pa, pb * _units(b, solved_b))


def _units(view: View, solved: View) -> float:
    """Stored depth units per pass depth unit."""
    ok = view.solid()
    return float(np.median(view.depth[ok] / np.maximum(solved.depth[ok], 1e-9))) if ok.any() else 1.0


def _grid(view: View, rows: int = 5, cols: int = 6) -> tuple[np.ndarray, np.ndarray]:
    """Evenly spread pixels on solid surfaces (all pixels if none are solid)."""
    h, w = view.depth.shape
    v, u = np.mgrid[h // (2 * rows) : h : h // rows, w // (2 * cols) : w : w // cols].reshape(2, -1)
    ok = view.solid()[v, u]
    return (v[ok], u[ok]) if ok.sum() >= 6 else (v, u)


def tie(a: View, b: View, weight: float) -> Link:
    """Keep two views where they are relative to each other, as far as nothing
    else says otherwise: points of `a` and where they are now in `b`'s axes.
    A new keyframe gets one to the keyframe that placed it (that alignment was
    a real measurement) and a weak one to the previous keyframe, so a stretch
    without other links still moves along with its neighbours."""
    pa = unproject(a.depth, a.k, np.eye(4))[_grid(a)]
    world = pa @ a.c2w[:3, :3].T + a.c2w[:3, 3]
    return Link(pa, (world - b.c2w[:3, 3]) @ b.c2w[:3, :3], weight)


def adjust(views: list[View], links: list[tuple[int, int, Link]], fixed: int = 0) -> list[Similarity]:
    """New camera-to-map similarity of every view (Gauss-Newton, robust).

    Each view starts at its current pose with scale 1; the result maps its
    camera axes (in its current depth units) to the map. `fixed` keeps its place,
    which also fixes the map's scale. Views without links don't move."""
    n = len(views)
    s = np.ones(n)
    r = np.stack([v.c2w[:3, :3] for v in views])
    t = np.stack([v.c2w[:3, 3] for v in views])
    links = [x for x in links if x[0] != x[1] and len(x[2].a)]
    if not links:
        return [Similarity(1.0, r[i], t[i]) for i in range(n)]
    sizes = np.array([len(x.a) for _, _, x in links] * 2)
    starts = np.r_[0, np.cumsum(sizes)[:-1]]
    # Compare every point in both directions, each time in the units of the camera
    # it lands in. In map units, shrinking the whole map would reduce the error.
    sa = np.array([i for i, _, _ in links] + [j for _, j, _ in links])
    sb = np.array([j for _, j, _ in links] + [i for i, _, _ in links])
    xa = np.concatenate([x.a for _, _, x in links] + [x.b for _, _, x in links])
    xb = np.concatenate([x.b for _, _, x in links] + [x.a for _, _, x in links])
    ia, ib = np.repeat(sa, sizes), np.repeat(sb, sizes)
    # Links count about the same, however many points they have.
    base = np.repeat([x.weight for _, _, x in links] * 2, sizes) / np.sqrt(np.repeat(sizes, sizes))
    reach = np.linalg.norm(xb, axis=1)
    linked = np.zeros(n, bool)
    linked[ia] = True
    anchor = fixed if linked[fixed] else int(np.argmax(linked))  # something must hold still

    for step in range(ROUNDS):
        pa = s[ia, None] * (r[ia] @ xa[:, :, None])[:, :, 0] + t[ia]
        pb = s[ib, None] * (r[ib] @ xb[:, :, None])[:, :, 0] + t[ib]
        unit = 1 / (s[ib] * reach)
        # Network depth is less reliable than the direction a pixel looks in:
        # errors along camera b's line of sight count less than sideways ones.
        ray = (pb - t[ib]) * unit[:, None]
        m = np.eye(3) - (1 - ALONG_RAY) * ray[:, :, None] * ray[:, None, :]
        e = (m @ (pa - pb)[:, :, None])[:, :, 0] * unit[:, None]
        # Start tolerant (a lap's drift can be large), then trust only what agrees.
        tolerance = max(0.03, 0.5 * 0.7**step)
        w = base * (1 / (1 + (np.linalg.norm(e, axis=1) / tolerance) ** 2))
        # Camera b's scale also sets the units, which is why b's change is taken
        # about pa: d/ds_b of (pa - pb) / s_b is -(pa - t_b) / s_b.
        ja = m @ _jacobian(pa - t[ia]) * unit[:, None, None]
        jb = m @ _jacobian(pa - t[ib]) * unit[:, None, None]
        wa, wb = ja * w[:, None, None], jb * w[:, None, None]
        # Sum per link first (rows of one link are contiguous), then per view pair.
        aa = np.add.reduceat(wa.transpose(0, 2, 1) @ ja, starts)
        bb = np.add.reduceat(wb.transpose(0, 2, 1) @ jb, starts)
        ab = np.add.reduceat(wa.transpose(0, 2, 1) @ jb, starts)
        blocks = np.zeros((n, n, 7, 7))
        np.add.at(blocks, (sa, sa), aa)
        np.add.at(blocks, (sb, sb), bb)
        np.add.at(blocks, (sa, sb), -ab)
        np.add.at(blocks, (sb, sa), -ab.transpose(0, 2, 1))
        grad = np.zeros((n, 7))
        np.add.at(grad, sa, np.add.reduceat((wa.transpose(0, 2, 1) @ e[:, :, None])[:, :, 0], starts))
        np.add.at(grad, sb, -np.add.reduceat((wb.transpose(0, 2, 1) @ e[:, :, None])[:, :, 0], starts))
        h = blocks.transpose(0, 2, 1, 3).reshape(n * 7, n * 7)
        g = grad.reshape(-1)
        diag = np.diag(h)
        h[np.diag_indices_from(h)] += 1e-4 * np.median(diag[diag > 0]) + 1e-12
        keep = np.repeat(linked, 7)
        keep[anchor * 7 : anchor * 7 + 7] = False
        d = np.zeros(n * 7)
        d[keep] = -np.linalg.solve(h[np.ix_(keep, keep)], g[keep])
        d = d.reshape(n, 7)
        for i in range(n):
            r[i] = _rotation(d[i, :3]) @ r[i]
        s *= np.exp(np.clip(d[:, 3], -0.5, 0.5))
        t += d[:, 4:]
    return [Similarity(float(s[i]), r[i], t[i]) for i in range(n)]


def _jacobian(p: np.ndarray) -> np.ndarray:
    """Change of a point (relative to its camera) per small turn, scale, shift."""
    j = np.zeros((len(p), 3, 7))
    x, y, z = p.T
    j[:, 0, 1], j[:, 0, 2] = z, -y
    j[:, 1, 0], j[:, 1, 2] = -z, x
    j[:, 2, 0], j[:, 2, 1] = y, -x
    j[:, :, 3] = p
    j[:, :, 4:] = np.eye(3)
    return j


def _rotation(w: np.ndarray) -> np.ndarray:
    angle = float(np.linalg.norm(w))
    if angle < 1e-12:
        return np.eye(3)
    x, y, z = w / angle
    k = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    return np.eye(3) + np.sin(angle) * k + (1 - np.cos(angle)) * k @ k
