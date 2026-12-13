"""Turn 2D detections into 3D objects, merge what several cameras see, track them.

* lift:  box + depth map -> position, size and heading in the space frame
* merge: the same thing seen by two cameras becomes one object
* track: stable IDs, smoothing, walking direction; things no camera currently
  sees stay where they were last seen instead of vanishing
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from itertools import count
from typing import Literal

import numpy as np

from app.schemas.vision import DetectedObject
from app.services.space.geometry import Similarity, in_frame, project, sample
from app.services.space.geometry_model import View
from app.services.space.look import Paint
from app.utils.spatial import containment, iou

Kind = Literal["person", "furniture", "item"]

# Typical width, height, depth (m) at rest. Measured size only stretches these
# within limits: one view sees a single side, so raw extents are unreliable.
TYPICAL_SIZE: dict[str, tuple[float, float, float]] = {
    "laptop": (0.33, 0.22, 0.24), "phone": (0.075, 0.01, 0.15), "tablet": (0.25, 0.01, 0.18),
    "airpods": (0.06, 0.03, 0.05), "headphones": (0.18, 0.08, 0.20), "computer mouse": (0.065, 0.04, 0.115),
    "keyboard": (0.40, 0.03, 0.14), "monitor": (0.58, 0.44, 0.18), "remote control": (0.05, 0.02, 0.17),
    "watch": (0.05, 0.02, 0.08), "wallet": (0.11, 0.02, 0.09), "keys": (0.08, 0.015, 0.06),
    "glasses": (0.14, 0.04, 0.12), "sunglasses": (0.14, 0.04, 0.12), "id card": (0.086, 0.004, 0.054),
    "passport": (0.09, 0.008, 0.125), "pen": (0.14, 0.012, 0.012), "book": (0.16, 0.03, 0.23),
    "notebook": (0.18, 0.02, 0.25), "water bottle": (0.07, 0.23, 0.07), "mug": (0.11, 0.10, 0.085),
    "soda can": (0.066, 0.122, 0.066), "backpack": (0.32, 0.46, 0.20), "handbag": (0.32, 0.28, 0.14),
    "umbrella": (0.08, 0.08, 0.60), "laptop charger": (0.07, 0.03, 0.07), "charging cable": (0.14, 0.015, 0.14),
    "chair": (0.52, 0.92, 0.54), "potted plant": (0.35, 0.55, 0.35), "trash can": (0.30, 0.42, 0.30),
    "lamp": (0.24, 0.48, 0.24), "teddy bear": (0.25, 0.32, 0.22), "box": (0.35, 0.28, 0.28),
}  # fmt: skip
# Big things whose size varies: use the measured extents, with a minimum depth.
MEASURED = {"table": 0.45, "couch": 0.75, "bed": 1.2, "cabinet": 0.35, "bookshelf": 0.28}
FURNITURE = {*MEASURED, "chair", "potted plant", "trash can", "lamp", "monitor"}
STANDS_ON_FLOOR = {"chair", "trash can"}
ELONGATED = {*MEASURED, "laptop", "keyboard", "monitor", "book", "notebook", "phone", "tablet", "pen", "remote control", "umbrella"}

# Lie on their largest side: their outline on the tabletop is their footprint.
FLAT = {
    "book", "notebook", "phone", "tablet", "keyboard", "remote control", "pen", "id card", "passport", "wallet",
    "glasses", "sunglasses", "keys", "computer mouse", "airpods", "watch", "charging cable", "laptop charger",
}  # fmt: skip
GRAZING = 0.3  # sine of the view angle below which a footprint is too foreshortened
SIZE_RANGE = (0.5, 1.9)  # believable sizes, relative to the typical one

LAPTOP_PARTS = {"keyboard", "monitor", "tablet"}  # also found on their own by the detector
MIN_POINTS = 12
ON_FLOOR = 0.02  # m
PERSON_GONE_SECONDS = 1.2
PERSON_HIDDEN_SECONDS = 6.0  # ...but someone who went behind something is still there
ITEM_GONE_SECONDS = 4.0
MISSES_TO_REMOVE = 5
WALKING_SPEED = 0.25  # m/s before a heading is shown

# Things that stay put are landmarks: every sighting refines one position estimate
# (a Kalman filter with zero velocity), weighted by how sure that sighting is.
# Measured on recordings with true positions (TUM RGB-D): depth along the line of
# sight is the weak part and gets worse with distance; sideways a camera is better.
RAY_NOISE = (0.05, 0.05)  # m, plus this much per meter of distance
SIDE_NOISE = (0.035, 0.012)
SIZE_NOISE = 0.1  # share of the thing's size: boxes of big or cut-off things wobble
DRIFT = 0.012  # m per square root of a second: the map itself shifts a little
MAX_SPREAD = 0.25  # m: never less sure than this about a thing seen long ago
GATE = 11.34  # squared Mahalanobis distance holding 99% of true matches (3 axes)
# One thing is one thing. Rooms have several of these, though, and one across the
# room is another one: found within this distance (m) it is the known one again.
# Anything else (phone, keys, laptop, the user's own items) there is one of, wherever.
SEVERAL = {
    "book": 1.0, "notebook": 1.0, "pen": 1.0, "mug": 1.0, "water bottle": 1.0, "soda can": 1.0, "box": 1.0,
    "keyboard": 1.2, "computer mouse": 1.2, "remote control": 1.2, "charging cable": 1.2, "laptop charger": 1.2,
    "couch": 2.5, "bed": 2.5,
}  # fmt: skip
SAME_FURNITURE = 1.0  # all other furniture
UNSURE = 0.6  # a find this much less certain than the known thing doesn't replace it
MAP_NOISE = 0.05  # m: extra room when a lost track is found again; more merges real neighbors
SURPRISING = 5.0  # sightings keep landing this far off: it was moved, so let go


@dataclass
class Sighting:
    """One detection placed in 3D. `position` is the center of its base."""

    name: str
    confidence: float
    position: np.ndarray
    size: np.ndarray  # width, height, depth
    yaw: float  # radians around y; the front faces +z at yaw 0
    distance: float  # from the camera
    cameras: set[str]
    ray: np.ndarray | None = None  # unit vector from the camera to it
    color: np.ndarray | None = None  # RGB 0-255
    paint: Paint | None = None  # a picture of it, straightened

    identity_score: float | None = None
    spatial_score: float | None = None
    faced: bool = False  # yaw read from its own long side, not just "faces the camera"

    @property
    def spread(self) -> np.ndarray:
        """Covariance of the position (m2): long along the line of sight."""
        sure = float(np.clip(self.confidence, 0.2, 1.0)) ** -0.5
        big = SIZE_NOISE * float(np.median(self.size))
        along = (RAY_NOISE[0] + RAY_NOISE[1] * self.distance) * sure
        side = (SIDE_NOISE[0] + SIDE_NOISE[1] * self.distance) * sure
        out = np.eye(3) * (side**2 + big**2)
        if self.ray is None:
            return np.eye(3) * (along**2 + big**2)
        return out + np.outer(self.ray, self.ray) * (along**2 - side**2)

    @property
    def kind(self) -> Kind:
        return "person" if self.name == "person" else "furniture" if self.name in FURNITURE else "item"

    @property
    def center(self) -> np.ndarray:
        return self.position + [0, self.size[1] / 2, 0]


def box_pixels(det: DetectedObject, shape: tuple[int, ...], inner: float = 0.0) -> tuple[slice, slice]:
    b = det.bounding_box
    h, w = shape[:2]
    x0, x1 = b.x + inner * b.width, b.x + (1 - inner) * b.width
    y0, y1 = b.y + inner * b.height, b.y + (1 - inner) * b.height
    col, row = int(x0 * w), int(y0 * h)
    return slice(row, max(row + 1, int(np.ceil(y1 * h)))), slice(col, max(col + 1, int(np.ceil(x1 * w))))


def object_depth(det: DetectedObject, view: View) -> float:
    """Distance of the object itself, not the wall behind it: the middle of its
    box, leaning toward the nearer surfaces."""
    return float(np.percentile(view.depth[box_pixels(det, view.depth.shape, 0.25)], 40))


def longest_side(det: DetectedObject, view: View) -> float:
    """Longest box side at the object's depth, in the view's units."""
    h, w = view.depth.shape
    z = object_depth(det, view)
    return max(det.bounding_box.width * w / view.k[0, 0], det.bounding_box.height * h / view.k[1, 1]) * z


def fully_in_frame(det: DetectedObject, margin: float = 0.01) -> bool:
    b = det.bounding_box
    return b.x > margin and b.y > margin and b.x + b.width < 1 - margin and b.y + b.height < 1 - margin


def clean_detections(detections: list[DetectedObject]) -> list[DetectedObject]:
    """One label per thing: drop weaker boxes on the same spot, and a "keyboard"
    or "monitor" that is part of a laptop."""
    kept: list[DetectedObject] = []
    for d in sorted(detections, key=lambda d: -d.confidence):
        if not d.bounding_box:
            continue
        if any(_same_box(k, d) for k in kept):
            continue
        kept.append(d)
    laptops = [d for d in kept if d.name == "laptop"]
    return [
        d for d in kept
        if not (d.name in LAPTOP_PARTS and any(containment(d.bounding_box, l.bounding_box) > 0.7 for l in laptops))
    ]  # fmt: skip


def _same_box(strong: DetectedObject, weak: DetectedObject) -> bool:
    if (strong.name == "person") != (weak.name == "person"):
        return False
    a, b = strong.bounding_box, weak.bounding_box
    if strong.name == weak.name:  # a person's legs or arm found again as a person, too
        return iou(a, b) > (0.5 if strong.name == "person" else 0.3) or containment(b, a) > 0.75
    return iou(a, b) > 0.6


def lift(det: DetectedObject, view: View, camera: str) -> Sighting | None:
    """One detection in 3D, with the direction it was seen from."""
    out = _lift(det, view, camera)
    if out is not None:
        ray = out.center - view.c2w[:3, 3]
        out.ray = ray / (np.linalg.norm(ray) + 1e-9)
    return out


def _lift(det: DetectedObject, view: View, camera: str) -> Sighting | None:
    """`view` must be in the space frame (y up, meters)."""
    h, w = view.depth.shape
    z = object_depth(det, view)
    outline = fit_mask(det.mask, view.depth.shape)
    if outline is None:
        region = box_pixels(det, view.depth.shape, 0.04)
        wide, tall = det.bounding_box.width * w / view.k[0, 0] * z, det.bounding_box.height * h / view.k[1, 1] * z
    else:
        region = outline
        z = float(np.median(view.depth[outline]))
        rows, cols = np.flatnonzero(outline.any(1)), np.flatnonzero(outline.any(0))
        wide, tall = np.ptp(cols) + 1, np.ptp(rows) + 1
        wide, tall = wide / view.k[0, 0] * z, tall / view.k[1, 1] * z
    depth, pts = view.depth[region], view.points()[region]
    reach = max(0.12 * z, 0.6 * max(wide, tall))
    body = pts[np.abs(depth - z) < reach]
    if len(body) < MIN_POINTS:
        return None
    eye = view.c2w[:3, 3]
    middle = np.median(body, axis=0)
    away = middle - eye
    away[1] = 0
    away /= np.linalg.norm(away) + 1e-9
    distance = float(np.linalg.norm(middle - eye))
    if det.name == "person":
        return _person(det, body, middle, away, distance, camera)

    yaw, faced = _heading(body, -away, det.name in ELONGATED)
    local = _rotate(body - middle, -yaw)
    lo, hi = np.percentile(local, [4, 96], axis=0)
    extent = hi - lo
    if det.name in MEASURED:
        size = np.maximum(extent, [0.3, 0.05, MEASURED[det.name]])
        base = middle + _rotate((lo + hi) / 2, yaw)
        if det.name == "table":  # mostly the top is visible; legs reach the floor
            top = float(np.percentile(body[:, 1], 75))
            size[1] = max(top, 0.04)
            position = np.array([base[0], 0.0 if top > 0.25 else top - size[1], base[2]])
            return Sighting(det.name, det.confidence, position, size, yaw, distance, {camera}, faced=faced)
        position = np.array([base[0], middle[1] + lo[1], base[2]])
        return Sighting(det.name, det.confidence, position, size, yaw, distance, {camera}, faced=faced)

    if det.name in STANDS_ON_FLOOR:
        top = float(np.percentile(body[:, 1], 95))
        typical = np.array(TYPICAL_SIZE[det.name])
        if 0.55 * typical[1] < top < 1.5 * typical[1]:  # its legs may be hidden; its top isn't
            size = np.array([typical[0], top, typical[2]])
            center = middle + away * 0.3 * size[2]
            return Sighting(
                det.name, det.confidence, np.array([center[0], 0.0, center[2]]), size, yaw, distance, {camera}
            )

    if det.name in FLAT and outline is not None:
        print_ = footprint(outline, view, float(np.median(body[:, 1])), np.array(TYPICAL_SIZE[det.name]), -away)
        if print_ is not None:
            place, size, yaw = print_
            return Sighting(det.name, det.confidence, place, size, yaw, distance, {camera})
    if det.name in TYPICAL_SIZE:
        typical = np.array(TYPICAL_SIZE[det.name])
        size = typical * float(np.clip(max(wide, tall) / typical.max(), 0.7, 1.4))
    else:  # user-named items and anything unlisted: trust the box
        side = float(np.clip(min(wide, tall), 0.02, 1.5))
        size = np.array([min(wide, 2.0), min(tall, 2.0), side])
    # Cameras see the near side; the middle of the object is a bit further back.
    center = middle + away * 0.3 * min(size[0], size[2])
    position = center - [0, size[1] / 2, 0]
    position[1] = max(position[1], 0.0)  # nothing sinks into the floor
    return Sighting(det.name, det.confidence, position, size, yaw, distance, {camera})


def fit_mask(mask: np.ndarray | None, shape: tuple[int, ...]) -> np.ndarray | None:
    """An outline from the camera picture, at the depth map's resolution."""
    if mask is None:
        return None
    rows = ((np.arange(shape[0]) + 0.5) * mask.shape[0] / shape[0]).astype(int)
    cols = ((np.arange(shape[1]) + 0.5) * mask.shape[1] / shape[1]).astype(int)
    out = mask[rows[:, None], cols[None, :]]
    return out if out.sum() >= MIN_POINTS else None


def footprint(
    outline: np.ndarray, view: View, top: float, typical: np.ndarray, toward_camera: np.ndarray
) -> tuple[np.ndarray, np.ndarray, float] | None:
    """Place (center of the base), size and yaw of something lying flat. Its
    outline is cast onto the level plane at its top, so only that one height is
    taken from the depth map; width, length and angle come from the picture."""
    import cv2

    v, u = np.nonzero(outline)
    rays = np.stack([(u + 0.5 - view.k[0, 2]) / view.k[0, 0], (v + 0.5 - view.k[1, 2]) / view.k[1, 1], np.ones(len(u))], -1)
    rays = rays @ view.c2w[:3, :3].T
    rays /= np.linalg.norm(rays, axis=1, keepdims=True)
    eye = view.c2w[:3, 3]
    if eye[1] - top < 0.05 or np.median(-rays[:, 1]) < GRAZING:
        return None
    rays = rays[rays[:, 1] < -0.5 * GRAZING]
    spots = (eye + rays * ((top - eye[1]) / rays[:, 1])[:, None])[:, [0, 2]]
    (x, z), (a, b), angle = cv2.minAreaRect(spots.astype(np.float32))
    turn = np.radians(angle)
    along = np.array([np.cos(turn), np.sin(turn)])  # direction of side a
    if a < b:
        a, b, along = b, a, np.array([-along[1], along[0]])
    lo, hi = SIZE_RANGE
    long_x = typical[0] >= typical[2]
    width, depth = (a, b) if long_x else (b, a)
    size = np.array([
        np.clip(width, lo * typical[0], hi * typical[0]), typical[1], np.clip(depth, lo * typical[2], hi * typical[2]),
    ])  # fmt: skip
    front = np.array([-along[1], along[0]]) if long_x else along
    if front @ toward_camera[[0, 2]] < 0:
        front = -front
    return np.array([x, max(top - size[1], 0.0), z]), size, float(np.arctan2(front[0], front[1]))


def _person(
    det: DetectedObject, body: np.ndarray, middle: np.ndarray, away: np.ndarray, distance: float, camera: str
) -> Sighting:
    """Head height is usually visible even when legs are behind a table, so a
    person stands (or sits) from the floor up to the top of their head."""
    head = float(np.percentile(body[:, 1], 98))
    height = float(np.clip(head, 0.9, 2.05))
    center = middle + away * 0.1
    return Sighting(
        "person", det.confidence, np.array([center[0], 0.0, center[2]]), np.array([0.48, height, 0.3]),
        float(np.arctan2(-away[0], -away[2])), distance, {camera},
    )  # fmt: skip


def _heading(body: np.ndarray, toward_camera: np.ndarray, elongated: bool) -> tuple[float, bool]:
    """Yaw of the front, and whether it was read from the shape. Long things align
    to their long side, facing the camera; anything else is only a guess: it faces
    whichever camera looked."""
    front, faced = toward_camera, False
    if elongated and len(body) >= 30:
        flat = body[:, [0, 2]] - np.median(body[:, [0, 2]], axis=0)
        values, vectors = np.linalg.eigh(flat.T @ flat / len(flat))
        if values[1] > 1.5 * values[0]:
            side = vectors[:, 1]
            normal = np.array([-side[1], side[0]])
            if normal @ toward_camera[[0, 2]] < 0:
                normal = -normal
            front, faced = np.array([normal[0], 0, normal[1]]), True
    return float(np.arctan2(front[0], front[2])), faced


def _rotate(p: np.ndarray, yaw: float) -> np.ndarray:
    c, s = np.cos(yaw), np.sin(yaw)
    x, z = p[..., 0], p[..., 2]
    return np.stack([c * x + s * z, p[..., 1], -s * x + c * z], -1)


def face_tables(sightings: list[Sighting], reach: float = 1.1) -> None:
    """A chair next to a table faces it. From one view the front can't be seen,
    and a chair turned the wrong way would stick through the tabletop."""
    tables = [s for s in sightings if s.name == "table"]
    for chair in sightings:
        if chair.name != "chair" or not tables:
            continue
        # Nearest point of each tabletop, in that table's own axes.
        best = None
        for t in tables:
            half = t.size[[0, 2]] / 2
            local = _rotate(chair.position - t.position, -t.yaw)
            edge = np.clip(local[[0, 2]], -half, half)
            inside = bool(np.all(np.abs(local[[0, 2]]) < half))
            gap = -1.0 if inside else float(np.linalg.norm(local[[0, 2]] - edge))
            if gap < reach and (best is None or gap < best[0]):
                best = (gap, t, local, half)
        if best is None:
            continue
        _, t, local, half = best
        # Sit at whichever long or short edge is closest, backrest outside.
        over = np.abs(local[[0, 2]]) - half
        axis = int(np.argmax(over))
        out = np.zeros(3)
        out[2 * axis] = np.sign(local[2 * axis]) or 1.0
        least = half[axis] + 0.12 * chair.size[2]
        if abs(local[2 * axis]) < least:
            local[2 * axis] = out[2 * axis] * least
        place = t.position + _rotate(local, t.yaw)
        chair.position = np.array([place[0], chair.position[1], place[2]])
        inward = _rotate(-out, t.yaw)
        chair.yaw = float(np.arctan2(inward[0], inward[2]))
        if isinstance(chair, Sighting):
            chair.faced = True  # read from where it stands, not from which camera looked


# --- merging across cameras ------------------------------------------------------------
def same_thing(a: Sighting, b: Sighting) -> bool:
    if (a.name == "person") != (b.name == "person"):
        return False
    apart = float(np.linalg.norm((a.center - b.center)[[0, 2]] if a.name == "person" else a.center - b.center))
    blur = 0.06 * max(a.distance, b.distance)  # depth error grows with range
    if a.name == "person":
        return apart < 0.45 + blur
    size = min(float(a.size.max()), float(b.size.max()))
    if a.name == b.name:
        return apart < 0.6 * size + 0.04 + blur
    # Two cameras can disagree on the name; then position and size must agree closely.
    ratio = float(a.size.max() / b.size.max())
    return a.kind == b.kind and 0.6 < ratio < 1.6 and apart < 0.35 * size


def merge_sightings(per_camera: list[list[Sighting]]) -> list[Sighting]:
    """The same object seen by several cameras -> one sighting. Nearest pairs
    first; two detections from one camera are never merged."""
    groups: list[list[Sighting]] = []
    for sightings in per_camera:
        pairs = sorted(
            (
                (min(float(np.linalg.norm(s.center - g.center)) for g in group), i, j)
                for i, s in enumerate(sightings)
                for j, group in enumerate(groups)
                if any(same_thing(s, g) for g in group)
            ),
            key=lambda p: p[0],
        )
        used_s: set[int] = set()
        used_g: set[int] = set()
        for _, i, j in pairs:
            if i in used_s or j in used_g:
                continue
            groups[j].append(sightings[i])
            used_s.add(i)
            used_g.add(j)
        groups += [[s] for i, s in enumerate(sightings) if i not in used_s]
    return [_combine(g) for g in groups]


def _combine(group: list[Sighting]) -> Sighting:
    if len(group) == 1:
        return group[0]
    best = max(group, key=lambda s: s.confidence)
    weight = np.array([s.confidence / max(s.distance, 0.2) ** 2 for s in group])
    weight /= weight.sum()
    # The heading from the nearest camera that read it from the shape, if any did.
    shaped = [s for s in group if s.faced]
    heading = min(shaped or group, key=lambda s: s.distance)
    return Sighting(
        best.name,
        # Independent views agreeing makes it more certain than either alone.
        float(1 - np.prod([1 - s.confidence for s in group])),
        sum(w * s.position for w, s in zip(weight, group, strict=True)),
        sum(w * s.size for w, s in zip(weight, group, strict=True)),
        heading.yaw,
        min(s.distance for s in group),
        set().union(*(s.cameras for s in group)),
        min(group, key=lambda s: s.distance).ray,
        next((s.color for s in sorted(group, key=lambda s: s.distance) if s.color is not None), None),
        max((s.paint for s in group if s.paint is not None), key=lambda p: p.score, default=None),
        faced=bool(shaped),
    )


# --- tracking ------------------------------------------------------------------------------
@dataclass
class Track:
    id: int
    name: str
    kind: Kind
    position: np.ndarray
    size: np.ndarray
    yaw: float
    confidence: float
    cameras: set[str]
    first_seen: float
    last_seen: float
    hits: int = 1
    misses: int = 0
    visible: bool = True
    velocity: np.ndarray = field(default_factory=lambda: np.zeros(3))
    measured: np.ndarray | None = None  # last raw position; speed comes from this, not the smoothed one
    names: dict[str, float] = field(default_factory=dict)
    seen_by: set[str] = field(default_factory=set)  # cameras at the last sighting
    shown: bool = False  # has been seen often enough to appear in the model
    spread: np.ndarray | None = None  # covariance of the position (m2); landmarks only
    rivals: set[int] = field(default_factory=set)  # tracks seen in the same picture: other things
    color: np.ndarray | None = None  # RGB 0-255, averaged over its sightings
    paint: Paint | None = None  # the best picture of it so far
    paint_version: int = 0
    hidden: bool = False  # something stands between it and every camera looking its way
    on: str | None = None  # what it stands on, filled in when the room is arranged
    spatial_score: float | None = None
    geometric_history: int = 0  # four most recent visible rounds, bit zero is the latest

    surprise: float = 0.0  # running squared Mahalanobis distance of its sightings
    turned: int = 0  # sightings in a row that put its long side clearly elsewhere
    shaped: bool = False  # its yaw has come from its own shape (or its table), not a camera's guess

    @property
    def repeat_geometry(self) -> bool:
        return self.visible and bool(self.geometric_history & 1) and self.geometric_history.bit_count() >= 2

    @property
    def center(self) -> np.ndarray:
        return self.position + [0, self.size[1] / 2, 0]

    @property
    def confirmed(self) -> bool:
        return self.hits >= 2

    @property
    def established(self) -> bool:
        """Seen often enough to be believed; one-off detections flicker."""
        return self.hits >= (4 if self.confidence >= 0.4 else 10)


TURNED = np.radians(35)  # furniture whose long side reads this far off has really been turned...
TURNED_SIGHTINGS = 3  # ...when this many sightings in a row agree


def _turn(t: Track, s: Sighting) -> None:
    """Follow a sighting's heading. Furniture holds still: which camera looked
    says nothing about which way a chair faces, and two cameras would keep
    swinging it between them. It only turns when its own shape says so, a little
    for small differences and all at once when it was clearly moved."""
    if t.kind != "furniture":
        period = np.pi if t.name in FLAT else 2 * np.pi
        t.yaw += 0.15 * ((s.yaw - t.yaw + period / 2) % period - period / 2)
        return
    if not s.faced:
        return
    if not t.shaped:  # until now only a guess from which camera looked: take the real one
        t.yaw, t.shaped, t.turned = s.yaw, True, 0
        return
    # A long side is the same either way round; a chair facing its table is not.
    period = np.pi if t.name in ELONGATED else 2 * np.pi
    turn = (s.yaw - t.yaw + period / 2) % period - period / 2
    if abs(turn) < TURNED:
        t.turned = 0
        t.yaw += 0.05 * turn
        return
    t.turned += 1
    if t.turned >= TURNED_SIGHTINGS:
        t.yaw = s.yaw  # as read, front toward the camera: which way a quarter turn went is otherwise a toss-up
        t.turned = 0


def _remember_look(t: Track, s: Sighting) -> None:
    if s.color is not None:
        t.color = s.color if t.color is None else 0.85 * t.color + 0.15 * s.color
    if s.paint is None or (t.paint is not None and s.paint.score < 1.3 * t.paint.score):
        return  # only a clearly better look replaces the picture, so it doesn't flicker
    paint = s.paint
    if paint.face == "top" and np.cos(s.yaw - t.yaw) < 0:  # seen with the other end in front
        paint = replace(paint, image=paint.image[::-1, ::-1])
    t.paint = paint
    t.paint_version += 1


def drifted(t: Track, now: float) -> np.ndarray:
    """How sure its place is by now: the map has shifted a little since."""
    spread = np.eye(3) * MAX_SPREAD**2 if t.spread is None else t.spread
    grown = spread + np.eye(3) * DRIFT**2 * max(now - t.last_seen, 0.0)
    return grown * min(1.0, 3 * MAX_SPREAD**2 / max(float(np.trace(grown)), 1e-12))


def surprise(t: Track, s: Sighting, now: float) -> float:
    """Squared Mahalanobis distance: how far off this sighting is, counted in how
    uncertain both it and the track are."""
    off = s.center - t.center
    return float(off @ np.linalg.solve(drifted(t, now) + s.spread, off))


def apart(a: Track, b: Track) -> float:
    """Squared Mahalanobis distance between two tracks' places."""
    off = a.center - b.center
    return float(off @ np.linalg.solve(a.spread + b.spread + np.eye(3) * MAP_NOISE**2, off))


class Tracker:
    def __init__(self, fixed: bool = False) -> None:
        # Fixed cameras watch the whole room at once, so how many of a thing they
        # see together is how many there are. A handheld phone sees one at a time.
        self.fixed = fixed
        self.tracks: list[Track] = []
        self._ids = count(1)
        self._at_once: dict[str, dict[int, int]] = {}  # name -> how many seen together -> how often

    def transform(self, change: Similarity) -> None:
        """Follow a correction of the space frame (scale or gravity refined)."""
        for t in self.tracks:
            floor = t.kind == "person" or (t.name in MEASURED.keys() | STANDS_ON_FLOOR and abs(t.position[1]) < ON_FLOOR)
            top = change.points(t.position + [0, t.size[1], 0])[1]
            t.position = change.points(t.position)
            if floor:  # a better idea of where the floor is doesn't lift what stands on it
                t.position[1] = 0.0
                if t.name == "table":  # what was measured is its top
                    t.size[1] = max(float(top), 0.04)
            t.measured = None if t.measured is None else change.points(t.measured)
            t.velocity = change.scale * (change.rotation @ t.velocity)
            # The front turns with the frame; furniture no longer drifts back by itself.
            front = change.rotation @ np.array([np.sin(t.yaw), 0.0, np.cos(t.yaw)])
            if np.hypot(front[0], front[2]) > 1e-6:
                t.yaw = float(np.arctan2(front[0], front[2]))
            t.turned = 0
            if t.spread is not None:
                t.spread = change.scale**2 * change.rotation @ t.spread @ change.rotation.T

    def update(self, sightings: list[Sighting], views: list[View], now: float) -> list[Track]:
        """`views` are the cameras that looked this time (space frame)."""
        pairs = []
        for i, s in enumerate(sightings):
            for j, t in enumerate(self.tracks):
                gap = self._gap(t, s, now)
                if gap is not None:
                    pairs.append((gap, i, j))
        used_s: set[int] = set()
        used_t: set[int] = set()
        for _, i, j in sorted(pairs):
            if i not in used_s and j not in used_t:
                used_s.add(i)
                used_t.add(j)
                self._follow(self.tracks[j], sightings[i], now)
        for j, t in enumerate(self.tracks):
            if j not in used_t:
                t.visible = False
                t.cameras = set()
                if self._should_be_visible(t, views):
                    t.misses += 1
                t.hidden = t.misses == 0 and self._behind_something(t, views)
        self.tracks = [t for t in self.tracks if not self._gone(t, now)]
        self._join_duplicates()
        self._join_landmarks()
        for i, s in enumerate(sightings):
            if i not in used_s:
                self.tracks.append(
                    Track(next(self._ids), s.name, s.kind, s.position.copy(), s.size.copy(), s.yaw, s.confidence,
                          set(s.cameras), now, now, measured=s.position.copy(), names={s.name: s.confidence},
                          seen_by=set(s.cameras), spread=None if s.kind == "person" else s.spread,
                          spatial_score=s.spatial_score, geometric_history=int(s.spatial_score is not None),
                          color=s.color, paint=s.paint, paint_version=int(s.paint is not None), shaped=s.faced)
                )  # fmt: skip
        seen = [t for t in self.tracks if t.last_seen == now and t.kind != "person"]
        for t in seen:
            t.rivals |= {o.id for o in seen if o is not t and o.name == t.name}
        self._one_of_each(seen)
        return [t for t in self.tracks if t.confirmed]

    def _join_landmarks(self) -> None:
        """A thing lost and found again may have started a second track. Two tracks
        of one name, too close together to tell apart and never in one picture at
        the same time, are one thing: the fresh sightings carry on the old track."""
        for new in sorted((t for t in self.tracks if t.spread is not None), key=lambda t: -t.first_seen):
            old = min(
                (
                    o for o in self.tracks
                    if o is not new and o.name == new.name and o.kind == new.kind and o.spread is not None
                    and o.first_seen <= new.first_seen and o.id not in new.rivals and new.id not in o.rivals
                    and o.last_seen < new.last_seen and apart(o, new) < GATE
                ),
                key=lambda o: apart(o, new),
                default=None,
            )  # fmt: skip
            if old is None or not new.confirmed:
                continue
            self._carry_on(old, new)

    def _carry_on(self, old: Track, new: Track) -> None:
        """`new` is `old`, seen again: the old track goes on from there."""
        hits, names = old.hits + new.hits, {n: old.names.get(n, 0) + new.names.get(n, 0) for n in {*old.names, *new.names}}
        keep = (old.id, old.first_seen, old.shown or new.shown, old.rivals | new.rivals)
        looks = [t for t in (new, old) if t.paint is not None]
        paint = max((t.paint for t in looks), key=lambda p: p.score, default=None)
        version = old.paint_version + new.paint_version
        if old.kind == "furniture" and old.shaped and not new.shaped:
            new.yaw, new.shaped, new.turned = old.yaw, True, old.turned  # the fresh one only guessed
        old.__dict__.update(new.__dict__)
        old.id, old.first_seen, old.shown, old.rivals = keep
        old.hits, old.names, old.paint, old.paint_version = hits, names, paint, version
        self.tracks = [t for t in self.tracks if t is not new]

    def _one_of_each(self, seen: list[Track]) -> None:
        """Once something is known, finding it elsewhere means it was moved (or the
        map drifted), not that there are two. There are as many of a thing as were
        ever in view at the same time, and for common things, one per place."""
        now: dict[str, int] = {}
        for t in seen:
            if t.established:
                now[t.name] = now.get(t.name, 0) + 1
        for name, n in now.items():
            times = self._at_once.setdefault(name, {})
            times[n] = times.get(n, 0) + 1
        groups: dict[str, list[Track]] = {}
        for t in self.tracks:
            if t.kind != "person" and t.established:
                groups.setdefault(t.name, []).append(t)
        for name, group in groups.items():
            if len(group) < 2:
                continue
            reach = SEVERAL.get(name, SAME_FURNITURE if group[0].kind == "furniture" else None)
            often = self._at_once.get(name, {})
            real = max((n for n in often if sum(c for m, c in often.items() if m >= n) >= 2), default=1)
            if reach is None:
                group.sort(key=lambda t: (-t.last_seen, -t.hits))
                # A single camera that sees both distinct keypoint-confirmed
                # tracks provides a lower bound even in the first established round.
                confirmed = [t for t in group if t.repeat_geometry]
                if confirmed:
                    counts = {}
                    for track in confirmed:
                        for camera in track.cameras:
                            counts[camera] = counts.get(camera, 0) + 1
                    real = max(real, max(counts.values(), default=0))
                    group.sort(key=lambda t: not t.repeat_geometry)
                for extra in group[real:]:
                    self._settle_copy(extra, [t for t in group[:real] if any(t is x for x in self.tracks)])
            else:
                for old in sorted(group, key=lambda t: t.last_seen):
                    twins = [
                        t for t in group
                        if t is not old and t.last_seen > old.last_seen and t.id not in old.rivals and old.id not in t.rivals
                        and any(t is x for x in self.tracks)
                        and np.linalg.norm((t.position - old.position)[[0, 2]]) < reach
                    ]  # fmt: skip
                    if twins:
                        self._settle_copy(old, twins)
                if group[0].kind == "furniture" and self.fixed:
                    self._fewer_copies(name, real, seen)

    def _fewer_copies(self, name: str, real: int, seen: list[Track]) -> None:
        """A room has as many chairs (tables, ...) as the cameras have seen at once.
        When the map drifts, the same chair turns up a metre or two off and the
        old copy stays where no camera looks. Beyond that count, the copies seen
        longest ago go; nothing in view now is touched."""
        group = [t for t in self.tracks if t.name == name and t.kind == "furniture" and t.established]
        if len(group) <= real:
            return
        in_view = {id(t) for t in seen}
        for old in sorted((t for t in group if id(t) not in in_view), key=lambda t: (t.last_seen, t.hits)):
            if len(group) <= real:
                break
            group.remove(old)
            self._settle_copy(old, group)

    def _settle_copy(self, old: Track, newer: list[Track]) -> None:
        """`old` is one of the `newer` ones, left at its former place."""
        if not newer:
            return
        new = min(newer, key=lambda t: float(np.linalg.norm(t.center - old.center)))
        if new.confidence < UNSURE * old.confidence:
            self.tracks = [t for t in self.tracks if t is not new]
        elif new.first_seen > old.first_seen:
            self._carry_on(old, new)
        else:
            self.tracks = [t for t in self.tracks if t is not old]

    def _join_duplicates(self) -> None:
        """Two labels on one thing can start two tracks; keep the better-seen one."""
        kept: list[Track] = []
        for t in sorted(self.tracks, key=lambda t: (-t.hits, t.id)):
            twin = next(
                (
                    k for k in kept
                    if k.kind == t.kind
                    and np.linalg.norm(k.center - t.center)
                    < (0.35 if t.kind == "person" else 0.3 * min(k.size.max(), t.size.max()))
                    and (k.kind == "person" or k.size.max() < 2 * t.size.max())
                ),
                None,
            )  # fmt: skip
            if twin is None:
                kept.append(t)
            else:
                twin.cameras |= t.cameras
                twin.visible |= t.visible
                twin.last_seen = max(twin.last_seen, t.last_seen)
        self.tracks = sorted(kept, key=lambda t: t.id)

    @staticmethod
    def _gap(t: Track, s: Sighting, now: float) -> float | None:
        """How far a sighting is from where this track should be (None: not it)."""
        if t.kind != s.kind:
            return None
        dt = min(now - t.last_seen, 1.5)
        if t.kind == "person":
            gap = float(np.linalg.norm((t.position + t.velocity * dt - s.position)[[0, 2]]))
            return gap if gap < 0.6 + 1.2 * dt else None
        gap = float(np.linalg.norm(t.center - s.center))
        size = min(float(t.size.max()), float(s.size.max()))
        odds = surprise(t, s, now)
        if s.name in t.names:
            return odds if odds < GATE else None
        return odds + 1.0 if gap < 0.35 * size else None  # same spot, other label

    @staticmethod
    def _follow(t: Track, s: Sighting, now: float) -> None:
        dt = max(now - t.last_seen, 1e-3)
        if t.kind == "person":
            step = (s.position - (t.position if t.measured is None else t.measured)) / dt
            t.velocity = 0.6 * t.velocity + 0.4 * np.clip(step, -3, 3)
            t.velocity[1] = 0
            t.measured = s.position.copy()
            blend = 0.6 * np.eye(3)
        else:
            t.surprise = 0.6 * t.surprise + 0.4 * surprise(t, s, now)
            before = drifted(t, now)
            if t.surprise > SURPRISING:  # not noise any more: start over from here
                before, t.surprise = before + s.spread, 0.0
            blend = before @ np.linalg.inv(before + s.spread)  # the Kalman gain
            t.spread = (np.eye(3) - blend) @ before
        t.position = t.position + blend @ (s.position - t.position)
        t.size = 0.85 * t.size + 0.15 * s.size
        # A book looks the same turned half around: which end is "front" can flip.
        _remember_look(t, s)
        _turn(t, s)
        for n in t.names:
            t.names[n] *= 0.95
        t.names[s.name] = t.names.get(s.name, 0.0) + s.confidence
        t.name = max(t.names, key=t.names.__getitem__)
        t.confidence = 0.7 * t.confidence + 0.3 * s.confidence
        t.cameras = set(s.cameras)
        t.seen_by = set(s.cameras)
        t.spatial_score = s.spatial_score
        previous = t.geometric_history if t.visible else 0
        t.geometric_history = ((previous << 1) | int(s.spatial_score is not None)) & 0b1111
        t.last_seen, t.visible, t.misses, t.hidden = now, True, 0, False
        t.hits += 1

    @staticmethod
    def _should_be_visible(t: Track, views: list[View]) -> bool:
        """Is some camera looking at its spot with nothing in front of it?"""
        for view in views:
            u, v, z = project(t.center, view.k, view.c2w)
            if in_frame(u, v, z, view.depth.shape) and sample(view.depth, u, v) > 0.88 * z:
                return True
        return False

    @staticmethod
    def _behind_something(t: Track, views: list[View]) -> bool:
        """In some camera's picture, but with something clearly nearer in the way."""
        for view in views:
            u, v, z = project(t.center, view.k, view.c2w)
            if in_frame(u, v, z, view.depth.shape) and sample(view.depth, u, v) < 0.8 * z:
                return True
        return False

    @staticmethod
    def _gone(t: Track, now: float) -> bool:
        unseen = now - t.last_seen
        if t.kind == "person":
            return unseen > (PERSON_HIDDEN_SECONDS if t.hidden else PERSON_GONE_SECONDS)
        if not t.confirmed:
            return unseen > 1.5
        return t.misses >= MISSES_TO_REMOVE and unseen > ITEM_GONE_SECONDS


def refine_centers(observations):
    """Triangulate unique item box centres, only with independent, agreeing rays.

    Same-label neighbours, nearly parallel rays and inconsistent depths stay
    separate for the normal one-to-one association pass.
    """
    groups = {}
    for sighting, box, view in observations:
        if sighting.kind != "item":
            continue
        h, w = view.depth.shape
        pixel = [(box.x + box.width/2)*w, (box.y + box.height/2)*h, 1.]
        direction = view.c2w[:3, :3] @ np.linalg.solve(view.k, pixel)
        direction /= np.linalg.norm(direction)
        perpendicular = np.eye(3) - np.outer(direction, direction)
        groups.setdefault(sighting.name, []).append((sighting, view.c2w[:3, 3], perpendicular))
    for group in groups.values():
        if len(group) < 2 or len(set().union(*(s.cameras for s, _, _ in group))) != len(group):
            continue
        if any(s.confidence < .4 for s, _, _ in group):
            continue
        system = sum(p for _, _, p in group)
        if np.linalg.cond(system) > 40:
            continue
        center = np.linalg.solve(system, sum(p @ eye for _, eye, p in group))
        if any(np.linalg.norm(p @ (center - eye)) > .04 or
               np.linalg.norm(center - s.center) > min(.25, .12*s.distance) or
               np.dot(center - eye, s.center - eye) <= 0 for s, eye, p in group):
            continue
        for s, _, _ in group:
            s.position = center - [0, s.size[1]/2, 0]
            s.position[1] = max(0., s.position[1])
