"""Loop closing: make all keyframes of a room agree with each other.

Keyframes are placed one after the other, each relative to earlier ones, so
small errors add up: after one lap around a room the first wall would appear a
second time, a meter off. This finds features shared by any two keyframes (also
first and last) and shifts, turns and scales all keyframes together until those
shared points coincide. The error is spread over the lap instead of piling up.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from app.services.space.geometry import Similarity, feature_matches, fit_similarity_robust, sample, unproject
from app.services.space.geometry_model import View

MIN_LINK_POINTS = 12
MAX_LINK_POINTS = 60
MAX_LINK_ERROR = 0.08  # fraction of range within which matched points must agree
ROUNDS = 14


@dataclass
class Link:
    """The same physical points seen by two views, in each camera's own axes."""

    a: np.ndarray  # (n, 3)
    b: np.ndarray


def link(a: View, b: View) -> Link | None:
    """Points both views see, if enough of them fit one rigid motion."""
    xa, xb = feature_matches(a, b)
    if len(xa) < MIN_LINK_POINTS:
        return None
    use = sample(a.solid(), xa[:, 0], xa[:, 1]) & sample(b.solid(), xb[:, 0], xb[:, 1])
    if use.sum() < MIN_LINK_POINTS:
        return None
    eye = np.eye(4)
    pa = sample(unproject(a.depth, a.k, eye), xa[use, 0], xa[use, 1])
    pb = sample(unproject(b.depth, b.k, eye), xb[use, 0], xb[use, 1])
    good = consistent(pa, pb)
    if good.sum() < max(MIN_LINK_POINTS, 0.2 * len(pa)):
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


def adjust(views: list[View], links: dict[tuple[int, int], Link], fixed: int = 0) -> list[Similarity]:
    """New camera-to-map similarity of every view (Gauss-Newton, robust).
    `fixed` keeps its place. Views without links keep theirs relative to nothing."""
    n = len(views)
    s = np.ones(n)
    r = np.stack([v.c2w[:3, :3] for v in views])
    t = np.stack([v.c2w[:3, 3] for v in views])
    pairs = list(links)
    if not pairs:
        return [Similarity(1.0, r[i], t[i]) for i in range(n)]
    ia = np.concatenate([np.full(len(links[p].a), p[0]) for p in pairs])
    ib = np.concatenate([np.full(len(links[p].b), p[1]) for p in pairs])
    xa, xb = np.concatenate([links[p].a for p in pairs]), np.concatenate([links[p].b for p in pairs])
    count = np.concatenate([np.full(len(links[p].a), len(links[p].a)) for p in pairs])
    # Compare every point in both directions, each time in the units of the camera
    # it lands in. In map units, shrinking the whole map would reduce the error.
    ia, ib, xa, xb = np.r_[ia, ib], np.r_[ib, ia], np.concatenate([xa, xb]), np.concatenate([xb, xa])
    base = 1.0 / np.sqrt(np.r_[count, count])  # links count about the same, however many points they have
    reach = np.linalg.norm(xb, axis=1)

    for step in range(ROUNDS):
        pa = s[ia, None] * np.einsum("nij,nj->ni", r[ia], xa) + t[ia]
        pb = s[ib, None] * np.einsum("nij,nj->ni", r[ib], xb) + t[ib]
        unit = 1 / (s[ib] * reach)
        e = (pa - pb) * unit[:, None]
        # Start tolerant (a lap's drift can be large), then trust only what agrees.
        tolerance = max(0.05, 0.6 * 0.75**step)
        w = base * (1 / (1 + (np.linalg.norm(e, axis=1) / tolerance) ** 2)) ** 2
        ja = _jacobian(pa - t[ia]) * unit[:, None, None]
        jb = _jacobian(pa - t[ib]) * unit[:, None, None]
        blocks = np.zeros((n, n, 7, 7))
        grad = np.zeros((n, 7))
        wa, wb = ja * w[:, None, None], jb * w[:, None, None]
        np.add.at(blocks, (ia, ia), np.einsum("nki,nkj->nij", wa, ja))
        np.add.at(blocks, (ib, ib), np.einsum("nki,nkj->nij", wb, jb))
        cross = np.einsum("nki,nkj->nij", wa, jb)
        np.add.at(blocks, (ia, ib), -cross)
        np.add.at(blocks, (ib, ia), -cross.transpose(0, 2, 1))
        np.add.at(grad, ia, np.einsum("nki,nk->ni", wa, e))
        np.add.at(grad, ib, -np.einsum("nki,nk->ni", wb, e))
        h = blocks.transpose(0, 2, 1, 3).reshape(n * 7, n * 7)
        g = grad.reshape(-1)
        h[np.diag_indices_from(h)] += 1e-5 * np.median(np.diag(h)[np.diag(h) > 0]) + 1e-12
        free = np.setdiff1d(np.arange(n * 7), np.arange(fixed * 7, fixed * 7 + 7))
        d = np.zeros(n * 7)
        d[free] = -np.linalg.solve(h[np.ix_(free, free)], g[free])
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
