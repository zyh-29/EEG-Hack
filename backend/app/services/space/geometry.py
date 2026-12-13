"""Geometry for the 3D space view. Plain numpy (OpenCV only for feature matching).

Conventions
* Camera axes: x right, y down, z forward. `c2w` is a 4x4 camera-to-world matrix.
* "Map" frame: whatever frame/scale the first network pass produced.
* "Space" frame (what the UI shows): y up, meters, the floor (or lowest
  surface) at y = 0. A `Similarity` converts map -> space.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

# A pair of views counts as matched only with real evidence that both see the
# same place. The network always returns *some* pose, even for unrelated rooms.
# Calibrated on TUM RGB-D (90 same-room pairs, 40 unrelated pairs): no unrelated
# pair passes; unrelated pairs reached at most 2 matches / 0.08 two-way overlap.
LOCATE_MIN_FEATURES = 18  # shared features that must agree on one camera pose
LOCATE_MIN_RATIO = 0.25
MATCH_MIN_FEATURES = 5
MATCH_MIN_FEATURE_RATIO = 0.06
MATCH_MIN_OVERLAP = 0.20
MATCH_MIN_SIMILARITY = 0.07


@dataclass(frozen=True)
class Similarity:
    """x -> scale * rotation @ x + translation"""

    scale: float
    rotation: np.ndarray
    translation: np.ndarray

    @staticmethod
    def identity() -> Similarity:
        return Similarity(1.0, np.eye(3), np.zeros(3))

    def points(self, p: np.ndarray) -> np.ndarray:
        return self.scale * (p @ self.rotation.T) + self.translation

    def pose(self, c2w: np.ndarray) -> np.ndarray:
        """Move a camera pose (the rotation stays orthonormal)."""
        out = np.eye(4)
        out[:3, :3] = self.rotation @ c2w[:3, :3]
        out[:3, 3] = self.points(c2w[:3, 3])
        return out

    def inverse(self) -> Similarity:
        r = self.rotation.T
        return Similarity(1 / self.scale, r, -(r @ self.translation) / self.scale)

    def then(self, other: Similarity) -> Similarity:
        """Apply self first, then `other`."""
        return Similarity(
            self.scale * other.scale, other.rotation @ self.rotation, other.points(self.translation)
        )


# --- projection ---------------------------------------------------------------
def unproject(depth: np.ndarray, k: np.ndarray, c2w: np.ndarray) -> np.ndarray:
    """Depth map -> (H, W, 3) world points."""
    h, w = depth.shape
    v, u = np.mgrid[0:h, 0:w] + 0.5
    cam = np.stack([(u - k[0, 2]) / k[0, 0] * depth, (v - k[1, 2]) / k[1, 1] * depth, depth], -1)
    return cam @ c2w[:3, :3].T + c2w[:3, 3]


def project(points: np.ndarray, k: np.ndarray, c2w: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """World points -> pixel u, v and depth z (z <= 0 means behind the camera)."""
    cam = (points - c2w[:3, 3]) @ c2w[:3, :3]
    z = cam[..., 2]
    safe = np.where(np.abs(z) < 1e-9, 1e-9, z)
    return cam[..., 0] / safe * k[0, 0] + k[0, 2], cam[..., 1] / safe * k[1, 1] + k[1, 2], z


def sample(image: np.ndarray, u: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Nearest-pixel lookup, clamped to the image."""
    col = np.clip(np.nan_to_num(u, posinf=0, neginf=0), 0, image.shape[1] - 1).astype(int)
    row = np.clip(np.nan_to_num(v, posinf=0, neginf=0), 0, image.shape[0] - 1).astype(int)
    return image[row, col]


def in_frame(u: np.ndarray, v: np.ndarray, z: np.ndarray, shape: tuple[int, ...]) -> np.ndarray:
    return (z > 0) & (u >= 0) & (u < shape[1]) & (v >= 0) & (v < shape[0])


def depth_edges(depth: np.ndarray, relative: float = 0.04) -> np.ndarray:
    """True next to depth jumps, where pixels mix foreground and background."""
    d = np.pad(depth, 1, mode="edge")
    near = np.minimum.reduce([d[1:-1, :-2], d[1:-1, 2:], d[:-2, 1:-1], d[2:, 1:-1]])
    far = np.maximum.reduce([d[1:-1, :-2], d[1:-1, 2:], d[:-2, 1:-1], d[2:, 1:-1]])
    return (far - near) > relative * depth


# --- alignment ------------------------------------------------------------------
def fit_similarity(src: np.ndarray, dst: np.ndarray, scale: float | None = None) -> Similarity:
    """Least-squares similarity mapping src -> dst (Umeyama). With `scale` given,
    only rotation and translation are fitted."""
    ms, md = src.mean(0), dst.mean(0)
    a, b = src - ms, dst - md
    u, d, vt = np.linalg.svd(b.T @ a / len(a))
    sign = np.ones(3)
    if np.linalg.det(u @ vt) < 0:
        sign[2] = -1
    r = u @ np.diag(sign) @ vt
    s = float((d * sign).sum() / max((a**2).sum(1).mean(), 1e-12)) if scale is None else scale
    return Similarity(s, r, md - s * (r @ ms))


def fit_similarity_robust(
    src: np.ndarray, dst: np.ndarray, spread: np.ndarray, rounds: int = 5, scale: float | None = None
) -> tuple[Similarity, float]:
    """Trimmed fit. `spread` is each point's distance from its camera, so errors
    are judged relative to range. Returns the fit and its median relative error."""
    keep = np.ones(len(src), bool)
    fit, err = Similarity.identity(), np.inf
    for _ in range(rounds):
        fit = fit_similarity(src[keep], dst[keep], scale)
        residual = np.linalg.norm(fit.points(src) - dst, axis=1) / np.maximum(spread, 1e-9)
        err = float(np.median(residual))
        keep = residual <= max(2.0 * err, 1e-4)
        if keep.sum() < 20:
            break
    return fit, err


def depth_scale(stored: list[np.ndarray], solved: list[np.ndarray]) -> float:
    """Scale between two depth solutions of the same images: the median per-pixel
    ratio. Unlike the scale of a point-cloud fit it is not pulled off by poses
    that disagree; that pull put whole keyframes into the map 20-30% too big or
    small, and the map's size drifted with every one."""
    ratios = np.concatenate([a / np.maximum(b, 1e-9) for a, b in zip(stored, solved, strict=True)])
    return float(np.median(ratios)) if len(ratios) else 1.0


def rotation_angle(r: np.ndarray) -> float:
    """Degrees."""
    return float(np.degrees(np.arccos(np.clip((np.trace(r) - 1) / 2, -1, 1))))


# --- do two views really see the same place? --------------------------------------
@dataclass(frozen=True)
class MatchEvidence:
    features: int  # feature matches that agree with the estimated geometry
    candidates: int  # all feature matches tried
    overlap: float  # share of surfaces both views agree on (the smaller direction)
    similarity: float  # how alike those surfaces look (-1..1)

    @property
    def matched(self) -> bool:
        by_features = (
            self.features >= MATCH_MIN_FEATURES
            and self.features >= MATCH_MIN_FEATURE_RATIO * self.candidates
        )
        by_surface = self.overlap >= MATCH_MIN_OVERLAP and self.similarity >= MATCH_MIN_SIMILARITY
        return by_features or by_surface


def overlap_mask(points: np.ndarray, view, tolerance: float = 0.08) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Which points `view` also sees, at the depth it measured. Returns mask, u, v."""
    u, v, z = project(points, view.k, view.c2w)
    ok = in_frame(u, v, z, view.depth.shape)
    seen = sample(view.depth, u, v)
    return ok & (np.abs(seen / np.maximum(z, 1e-9) - 1) < tolerance), u, v


def match_evidence(a, b) -> MatchEvidence:
    """Check an estimated relative pose against the actual pixels. `a` and `b`
    are Views (image, depth, k, c2w) already in the same frame."""
    import cv2

    pa, pb = a.points(), b.points()
    overlaps, likeness = [], []
    for pts, src, dst in ((pa, a, b), (pb, b, a)):
        ok, u, v = overlap_mask(pts, dst)
        overlaps.append(float(ok.mean()))
        g = src.gray().astype(np.float32)
        warped = cv2.remap(dst.gray(), u.astype(np.float32), v.astype(np.float32), cv2.INTER_LINEAR)
        likeness.append(_local_correlation(g, warped.astype(np.float32), ok))

    xa, xb = feature_matches(a, b)
    features = 0
    if len(xa):
        u, v, z = project(sample(pa, xa[:, 0], xa[:, 1]), b.k, b.c2w)
        miss = np.hypot(u - xb[:, 0], v - xb[:, 1])
        features = int(((z > 0) & (miss < 0.03 * max(b.depth.shape))).sum())
    return MatchEvidence(features, len(xa), min(overlaps), min(likeness))


def feature_matches(a, b) -> tuple[np.ndarray, np.ndarray]:
    """Pixels of distinctive features found in both images (n x 2 each)."""
    import cv2

    (ka, da), (kb, db) = a.keypoints(), b.keypoints()
    none = np.zeros((0, 2))
    if da is None or db is None or len(da) < 2 or len(db) < 2:
        return none, none
    pairs = [m[0] for m in cv2.BFMatcher().knnMatch(da, db, k=2) if len(m) == 2 and m[0].distance < 0.8 * m[1].distance]
    if not pairs:
        return none, none
    return ka[[m.queryIdx for m in pairs]], kb[[m.trainIdx for m in pairs]]


def locate_by_features(view, known: list) -> tuple[np.ndarray, float, int] | None:
    """Camera pose computed directly from features shared with already placed
    views, whose 3D points are known. Independent of the pose the network guessed.
    Each known view is tried alone first: ones that are slightly off would
    otherwise outvote the good one. Returns (c2w, depth scale, agreeing features)."""
    import cv2

    tolerance = 0.012 * max(view.depth.shape)
    pairs = []
    best: tuple[int, np.ndarray, np.ndarray] | None = None
    for other in known:
        xa, xb = feature_matches(view, other)
        if len(xa):
            use = sample(other.solid(), xb[:, 0], xb[:, 1]).astype(bool)
            xa, xb = xa[use], xb[use]
        if len(xa) < 8:
            continue
        uv, xyz = xa.astype(np.float64), sample(other.points(), xb[:, 0], xb[:, 1]).astype(np.float64)
        pairs.append((uv, xyz))
        cv2.setRNGSeed(0)
        ok, rvec, tvec, inliers = cv2.solvePnPRansac(
            xyz, uv, view.k, None,
            iterationsCount=400, reprojectionError=tolerance, confidence=0.999, flags=cv2.SOLVEPNP_EPNP,
        )  # fmt: skip
        if not ok or inliers is None or len(inliers) < LOCATE_MIN_RATIO * len(uv):
            continue
        if best is None or len(inliers) > best[0]:
            best = len(inliers), rvec, tvec
    if best is None or best[0] < LOCATE_MIN_FEATURES:
        return None
    # Every other view that agrees with this pose helps to refine it.
    uv, xyz = np.concatenate([p[0] for p in pairs]), np.concatenate([p[1] for p in pairs])
    _, rvec, tvec = best
    miss = np.linalg.norm(cv2.projectPoints(xyz, rvec, tvec, view.k, None)[0][:, 0] - uv, axis=1)
    uv, xyz = uv[miss < tolerance], xyz[miss < tolerance]
    if len(uv) < LOCATE_MIN_FEATURES:
        return None
    spread = np.ptp(np.percentile(uv, [10, 90], axis=0), axis=0)
    if spread.max() < 0.15 * max(view.depth.shape):
        return None  # all on one small thing: the angle would be a guess
    rvec, tvec = cv2.solvePnPRefineLM(xyz, uv, view.k, None, rvec, tvec)
    w2c = np.eye(4)
    w2c[:3, :3], w2c[:3, 3] = cv2.Rodrigues(rvec)[0], tvec[:, 0]
    z = xyz @ w2c[2, :3] + w2c[2, 3]
    ratio = z / np.maximum(sample(view.depth, uv[:, 0], uv[:, 1]), 1e-9)
    scale = float(np.median(ratio))
    if scale <= 0 or np.median(np.abs(ratio / scale - 1)) > 0.15:
        return None  # the depths don't fit this pose
    return np.linalg.inv(w2c), scale, len(uv)


def _local_correlation(a: np.ndarray, b: np.ndarray, mask: np.ndarray, window: int = 15) -> float:
    """Median windowed correlation of two images over textured, masked areas."""
    import cv2

    m = mask.astype(np.float32)

    def blur(x: np.ndarray) -> np.ndarray:
        return cv2.boxFilter(x, -1, (window, window))

    n = blur(m) + 1e-6
    ma, mb = blur(a * m) / n, blur(b * m) / n
    va, vb = blur(a * a * m) / n - ma**2, blur(b * b * m) / n - mb**2
    corr = (blur(a * b * m) / n - ma * mb) / np.sqrt(np.maximum(va * vb, 1e-6))
    use = (n > 0.8) & mask & (va > 60)
    return float(np.median(corr[use])) if use.sum() > 300 else 0.0


# --- gravity ------------------------------------------------------------------------
def estimate_up(points: np.ndarray, cameras: list[np.ndarray], seed: int = 0) -> tuple[np.ndarray, float]:
    """Which way is up, from the biggest horizontal surface (floor, table).

    Cameras are assumed to be held roughly level (little roll), not level in
    pitch: phones are usually propped looking down. So "up" must be nearly
    perpendicular to every camera's x axis and lie on its upper side.
    Returns (unit up vector, share of points on that surface); without a clear
    surface, falls back to the cameras' average up axis with share 0.
    """
    fallback = -np.mean([c[:3, 1] for c in cameras], axis=0)
    fallback /= np.linalg.norm(fallback) + 1e-12
    if len(points) < 200:
        return fallback, 0.0
    rng = np.random.default_rng(seed)
    pts = points[rng.choice(len(points), min(6000, len(points)), replace=False)]
    center = np.median(pts, axis=0)
    size = float(np.median(np.linalg.norm(pts - center, axis=1)))
    tri = pts[rng.integers(0, len(pts), (3000, 3))]
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    length = np.linalg.norm(n, axis=1)
    ok = length > 1e-4 * size**2
    n, origin = n[ok] / length[ok, None], tri[ok, 0]
    n[(n @ fallback) < 0] *= -1

    right = np.array([c[:3, 0] for c in cameras])
    upper = np.array([-c[:3, 1] for c in cameras])
    level = np.median(np.abs(n @ right.T), axis=1) < np.sin(np.radians(18))
    plausible = level & (np.median(n @ upper.T, axis=1) > np.cos(np.radians(72)))
    # The surface must be below the cameras that look at it.
    centers = np.array([c[:3, 3] for c in cameras])
    plausible &= np.median(np.einsum("ij,ikj->ik", n, centers[None] - origin[:, None]), axis=1) > 0
    n, origin = n[plausible], origin[plausible]
    if len(n) == 0:
        return fallback, 0.0
    dist = np.abs(pts @ n.T - np.einsum("ij,ij->i", n, origin))
    tol = 0.02 * size
    votes = (dist < tol).sum(0)
    best = int(np.argmax(votes))
    share = float(votes[best] / len(pts))
    if share < 0.06:
        return fallback, 0.0
    on = pts[dist[:, best] < tol]
    _, _, vt = np.linalg.svd(on - on.mean(0), full_matrices=False)
    up = vt[2] if vt[2] @ n[best] > 0 else -vt[2]
    return up / np.linalg.norm(up), share


def upright_rotation(up: np.ndarray, forward: np.ndarray) -> np.ndarray:
    """Rotation into a y-up frame in which `forward` points along -z."""
    y = up / np.linalg.norm(up)
    f = forward - (forward @ y) * y
    if np.linalg.norm(f) < 1e-3:
        f = np.cross(y, [1.0, 0, 0]) if abs(y[0]) < 0.9 else np.cross(y, [0, 1.0, 0])
    z = -f / np.linalg.norm(f)
    return np.stack([np.cross(y, z), y, z])


# --- scale -----------------------------------------------------------------------------
# Longest side in meters of everyday things whose size barely varies. The network's
# geometry has no units; these recognized objects supply them.
KNOWN_SIZES = {
    "laptop": 0.33,
    "keyboard": 0.40,
    "computer mouse": 0.115,
    "phone": 0.15,
    "water bottle": 0.23,
    "mug": 0.12,
    "soda can": 0.122,
    "backpack": 0.46,
    "monitor": 0.58,
}
# Detector boxes run slightly larger than the object. Set so the estimate is
# unbiased on TUM RGB-D desk scenes, where single estimates land within ~25%.
BOX_SLACK = 1.07


LABEL_WEIGHT_CAP = 8  # sightings: one object always in view can't outvote the rest
LABEL_OUTLIER = 0.4  # a kind whose size disagrees with the others by more is left out


def scale_from_sizes(measured: list[tuple[str, float, float]]) -> tuple[float | None, int]:
    """(name, measured longest side in map units, confidence) -> meters per unit.

    Each kind of object first gives its own median, so a laptop that stays in
    view all session counts as one witness, not hundreds. Kinds are then
    weighted by how sure and how often they were seen (capped), a kind that
    disagrees with the rest by more than 40% is left out (a 17-inch laptop, a
    mislabelled box), and the weighted median of the others decides.
    Returns (scale or None, number of sightings of known objects)."""
    by_name: dict[str, list[tuple[float, float]]] = {}
    for name, size, conf in measured:
        if name in KNOWN_SIZES and size > 1e-6:
            by_name.setdefault(name, []).append((KNOWN_SIZES[name] * BOX_SLACK / size, conf))
    if not by_name:
        return None, 0
    kinds = []
    for votes in by_name.values():
        values = np.array([v for v, _ in votes])
        weight = min(len(votes), LABEL_WEIGHT_CAP) * float(np.mean([c for _, c in votes]))
        kinds.append((float(np.median(values)), weight, len(votes)))

    def weighted_median(items):
        items = sorted(items)
        weights = np.cumsum([w for _, w, _ in items])
        return items[int(np.searchsorted(weights, weights[-1] / 2))][0]

    middle = weighted_median(kinds)
    if len(kinds) >= 3:
        agreeing = [k for k in kinds if abs(k[0] / middle - 1) <= LABEL_OUTLIER]
        if len(agreeing) >= 2:
            kinds = agreeing
            middle = weighted_median(kinds)
    return float(middle), sum(len(v) for v in by_name.values())


# --- floor ----------------------------------------------------------------------------
FLOOR_BIN = 0.05  # m
FLOOR_SHARE = 0.2  # of the largest level surface's area


def floor_height(points: np.ndarray, triangles: np.ndarray) -> float | None:
    """Height of the floor in an upright scan (meters): the lowest level surface
    facing up that is big enough. Judged by area: a desk right in front of the
    camera has many times more points than the floor behind it, which made the
    desk look like the floor. None without a clear level surface."""
    if len(triangles) == 0:
        return None
    a, b, c = (points[triangles[:, i]] for i in range(3))
    n = np.cross(b - a, c - a)
    length = np.linalg.norm(n, axis=1)
    up = n[:, 1] > 0.9 * np.maximum(length, 1e-12)
    if length[up].sum() / 2 < 0.1:
        return None
    y, area = (a[up, 1] + b[up, 1] + c[up, 1]) / 3, length[up] / 2
    edges = np.arange(y.min() - 2 * FLOOR_BIN, y.max() + 3 * FLOOR_BIN, FLOOR_BIN)
    smooth = np.convolve(np.histogram(y, bins=edges, weights=area)[0], [1, 1, 1], mode="same")
    strong = np.flatnonzero(smooth >= FLOOR_SHARE * smooth.max())
    first = int(strong[0])
    while first + 1 < len(smooth) and smooth[first + 1] > smooth[first]:
        first += 1
    near = np.abs(y - (edges[first] + edges[first + 1]) / 2) < 1.5 * FLOOR_BIN
    order = np.argsort(y[near])
    share = np.cumsum(area[near][order])
    return float(y[near][order][np.searchsorted(share, share[-1] / 2)])


def floor_level(heights: np.ndarray, bins: int = 120) -> float:
    """Height of the lowest substantial horizontal layer (the floor if a camera
    sees it, otherwise the lowest table or shelf)."""
    if len(heights) < 50:
        return float(heights.min()) if len(heights) else 0.0
    lo, hi = np.percentile(heights, [0.5, 99.5])
    if hi - lo < 1e-6:
        return float(lo)
    hist, edges = np.histogram(heights, bins=bins, range=(lo, hi))
    smooth = np.convolve(hist, [1, 1, 1], mode="same")
    strong = np.flatnonzero(smooth >= 0.35 * smooth.max())
    first = int(strong[0])
    # climb to the local peak of that layer
    while first + 1 < bins and smooth[first + 1] > smooth[first]:
        first += 1
    return float((edges[first] + edges[first + 1]) / 2)
