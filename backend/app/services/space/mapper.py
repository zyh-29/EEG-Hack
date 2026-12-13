"""Keyframe map: places every camera in one shared world and remembers surfaces.

Each update solves the current camera images together with a few stored
keyframes. Because the keyframes' geometry is already known, aligning the new
solution to them (thousands of same-pixel 3D points) puts the current cameras
into the existing map. A camera only counts as placed if `match_evidence`
confirms it really sees the same place as a keyframe.

Phones that stand still refresh their own keyframe as the scene changes; a phone
that moves adds keyframes, so walking around a room extends the map.
"""

from __future__ import annotations

import itertools
import logging
import time
from dataclasses import dataclass, field

import numpy as np
from PIL import Image

from app.services.space.adjust import Link, adjust, solved_link, tie
from app.services.space.geometry import (
    MatchEvidence,
    Similarity,
    depth_scale,
    feature_matches,
    fit_similarity_robust,
    in_frame,
    locate_by_features,
    match_evidence,
    overlap_mask,
    project,
    rotation_angle,
    sample,
    unproject,
)
from app.services.space.geometry_model import GeometryModel, View

logger = logging.getLogger(__name__)

PIECE_AFTER_LOST_SECONDS = 30.0  # start a piece only for a camera that was on the map recently
MAX_PIECE_KEYFRAMES = 24
PIECE_JOIN_TRIES = 3  # rounds back on the map in which the piece must recognize the same image
MAX_KEYFRAMES = 60  # about one whole room
MAX_VIEWS = 8  # per network pass
MAX_ALIGN_ERROR = 0.12  # median alignment error (fraction of range) to trust a pass
LOST_AFTER = 3  # failed checks in a row before a placed camera counts as lost
NEW_KEYFRAME_COVERAGE = 0.85  # add a keyframe when less than this is already mapped
REFRESH_SECONDS = 6.0
RELOCATE_SECONDS = 20.0
UNPLACED_EVERY = 3  # rounds between attempts to place an unmatched camera
STILL_DISTANCE = 0.03  # pose change (fraction of scene depth) treated as "not moving"
STILL_DEGREES = 2.0
SAME_PICTURE = 0.9  # share of unchanged pixels that proves a camera stood still
SURE_FEATURES = 60  # this many agreeing features settle a position at once
MIN_SHARPNESS = 25.0  # variance of the Laplacian; below this an image is motion-blurred
SURFACE_STEP = 5  # pixels between surface vertices
LINK_SECONDS = 0.08  # time per network pass spent checking which keyframes it saw together
LINK_TRIES = 2  # passes in which a keyframe pair must fail to share a view before it's given up
ADJUST_SECONDS = 5.0  # at most this often re-balance the whole map (it takes ~0.1-0.2 s)
PREVIOUS_TIE = 0.3  # weight of a fallback tie to the previous keyframe vs a measured link


@dataclass
class CameraImage:
    device_id: str
    image: Image.Image
    people: list[tuple[float, float, float, float]] = field(default_factory=list)  # x, y, w, h (0-1)
    exclusions: list[tuple[float,float,float,float]] = field(default_factory=list)


@dataclass
class Piece:
    """Keyframes mapped while a camera was lost, not yet joined to the main map."""

    map: SpaceMap
    tries: int = 0


@dataclass
class Keyframe:
    device_id: str
    view: View
    at: float
    serial: int = -1  # stable name for links; -1 for stand-ins that aren't stored


@dataclass
class Placement:
    view: View  # latest geometry of this camera, in the map frame
    evidence: MatchEvidence | None
    matched_with: set[str] = field(default_factory=set)  # other cameras sharing its view
    misses: int = 0
    moving: bool = False
    placed_by: Keyframe | None = None  # the keyframe whose match confirmed this position


@dataclass
class Surface:
    vertices: np.ndarray  # (n, 3)
    colors: np.ndarray  # (n, 3) uint8
    triangles: np.ndarray  # (m, 3) vertex indices


@dataclass
class UpdateResult:
    placed: dict[str, Placement]
    map_changed: bool = False
    aligned: bool = True


class SpaceMap:
    def __init__(self, model: GeometryModel, clock=time.monotonic, pieces: bool = True) -> None:
        self.model = model
        self.clock = clock
        self.keyframes: list[Keyframe] = []
        self.placements: dict[str, Placement] = {}
        self.alignment: dict[str, float] = {}
        self.triangles_by_device: dict[str, int] = {}
        self._round = 0
        self._placed_at: dict[str, float] = {}
        self._last_view: dict[str, View] = {}  # newest sharp image with a confirmed position
        self._candidates: dict[str, np.ndarray] = {}  # matched once; needs a second, consistent match
        self._serials = itertools.count()
        # Loop closing: what keyframe pairs have in common, by serial pair.
        self._links: dict[tuple[int, int], Link] = {}  # seen together by a network pass
        self._ties: dict[tuple[int, int], Link] = {}  # measured when a keyframe was added
        self._failed: dict[tuple[int, int], int] = {}
        self._linked_at_adjust = 0
        self._adjusted_at = -1e9
        self.adjust_ms: float | None = None
        # Lost cameras map what they see into a separate piece, joined on return.
        self._use_pieces = pieces
        self._pieces: dict[str, Piece] = {}

    # --- update -------------------------------------------------------------------
    def update(self, images: list[CameraImage]) -> UpdateResult:
        self.alignment.clear()
        if not images:
            return UpdateResult({})
        if not self.keyframes:
            return self._start(images)

        self._round += 1
        known = [i for i in images if i.device_id in self.placements]
        # Cameras that don't match the map (yet) get a pass of their own: solved
        # together, an unrelated view would disturb the others. A phone that was on
        # the map a moment ago is retried every round, others only now and then.
        now = self.clock()
        unknown = [
            i
            for i in images
            if i.device_id not in self.placements
            and (
                not known
                or i.device_id in self._candidates
                or now - self._placed_at.get(i.device_id, -1e9) < RELOCATE_SECONDS
                or self._round % UNPLACED_EVERY == 0
            )
        ]
        result = _merge([self._solve_batch(b) for b in [*self._by_shared_view(known), *([i] for i in unknown)]])
        self._placed_at.update(dict.fromkeys(result.placed, now))
        if self._use_pieces:
            result.map_changed |= self._grow_pieces(images, result.placed, now)
        result.map_changed |= self._close_loops()  # moves placements (the same objects) along
        self._find_shared_views(result.placed)
        return result

    def _grow_pieces(self, images: list[CameraImage], placed: dict[str, Placement], now: float) -> bool:
        """A phone that walks into a part of the room no keyframe shows can't be
        placed: nothing on the map looks like it. Rather than lose everything it
        sees until it comes back, it builds a separate piece of map meanwhile.
        When the phone is recognized on the main map again, the same image is
        placed in the piece too, which says exactly where the piece belongs."""
        changed = False
        for img in images:
            device = img.device_id
            piece = self._pieces.get(device)
            if device not in placed:
                lost_for = now - self._placed_at.get(device, -1e9)
                if piece is None and lost_for < PIECE_AFTER_LOST_SECONDS and device in self._last_view:
                    piece = self._pieces[device] = Piece(SpaceMap(self.model, self.clock, pieces=False))
                if piece is not None and len(piece.map.keyframes) < MAX_PIECE_KEYFRAMES:
                    piece.map.update([img])
                continue
            if piece is None:
                continue
            if not piece.map.keyframes:
                del self._pieces[device]
                continue
            found = piece.map.update([img]).placed.get(device)
            if found is not None and self._join(piece.map, found.view, placed[device].view):
                logger.info("3D map: joined a piece of %d keyframes mapped by %s", len(piece.map.keyframes), device)
                del self._pieces[device]
                changed = True
                continue
            piece.tries += 1
            if piece.tries >= PIECE_JOIN_TRIES:
                del self._pieces[device]
        return changed

    def _join(self, piece: SpaceMap, there: View, here: View) -> bool:
        """Move a piece's keyframes into this map. `there` and `here` are the same
        image as placed in the piece and in this map."""
        ok = there.solid() & here.solid()
        if ok.mean() < 0.2:
            return False
        scale = float(np.median(here.depth[ok] / np.maximum(there.depth[ok], 1e-9)))
        rotation = here.c2w[:3, :3] @ there.c2w[:3, :3].T
        move = Similarity(scale, rotation, here.c2w[:3, 3] - scale * rotation @ there.c2w[:3, 3])
        previous = None
        for key in piece.keyframes:
            moved = Keyframe(key.device_id, key.view.moved(move.pose(key.view.c2w), scale), self.clock(), next(self._serials))
            if len(self.keyframes) >= MAX_KEYFRAMES:
                self._drop_most_redundant()
            self.keyframes.append(moved)
            if previous is not None:
                self._ties[(previous.serial, moved.serial)] = tie(previous.view, moved.view, PREVIOUS_TIE)
            previous = moved
        return True

    def _by_shared_view(self, images: list[CameraImage]) -> list[list[CameraImage]]:
        """Cameras looking at the same things are solved together (they sharpen each
        other); ones that share nothing would only confuse the network."""
        index = {i.device_id: n for n, i in enumerate(images)}
        links: dict[int, set[int]] = {n: set() for n in range(len(images))}
        for device, n in index.items():
            for other in self.placements[device].matched_with & index.keys():
                links[n].add(index[other])
                links[index[other]].add(n)
        groups = {frozenset(_component(links, n)) for n in range(len(images))}
        return [[images[n] for n in sorted(g)] for g in sorted(groups, key=min)]

    def _solve_batch(self, images: list[CameraImage]) -> UpdateResult:
        anchors = self._choose_anchors(images)
        views = self.model.infer([Image.fromarray(k.view.image) for k in anchors] + [i.image for i in images])
        solved, current = views[: len(anchors)], views[len(anchors) :]
        fit, error = self._align(solved, anchors)
        aligned = error <= MAX_ALIGN_ERROR
        if not aligned and len(images) > 1:
            # Solved together, cameras far apart (a fixed camera and a phone walking
            # off) can confuse the network. Each alone usually aligns fine, which
            # beats placing them all from features.
            logger.debug("3D map: joint pass rejected (alignment error %.3f), solving apart", error)
            return _merge([self._solve_batch([i]) for i in images])
        if not aligned:  # the network contradicts the map; features may still place the cameras
            logger.debug("3D map: pass rejected (alignment error %.3f)", error)

        placed: dict[str, Placement] = {}
        for img, view in zip(images, current, strict=True):
            if np.isfinite(error):
                self.alignment[img.device_id] = float(error)
            view = view.moved(fit.pose(view.c2w), fit.scale)
            view.blocked = people_mask(view.depth.shape, img.people)
            placement = self._place(img.device_id, view, anchors, aligned)
            if placement is not None:
                placed[img.device_id] = placement
        self.placements = {**{d: p for d, p in self.placements.items() if d not in {i.device_id for i in images}}, **placed}
        confirmed = {d: p for d, p in placed.items() if p.misses == 0}
        changed = self._maybe_refresh(confirmed)
        before = {k.serial for k in self.keyframes}
        changed |= self._maybe_extend(confirmed, anchors, solved, fit if aligned else None)
        pass_views = {id(k): v for k, v in zip(anchors, solved, strict=True)}
        by_device = {i.device_id: v for i, v in zip(images, current, strict=True)}
        pass_views.update({id(k): by_device[k.device_id] for k in self.keyframes if k.serial not in before})
        self._link_pass(pass_views)
        for device, p in confirmed.items():
            if p.view.sharpness() >= MIN_SHARPNESS:
                self._last_view[device] = p.view
        return UpdateResult(confirmed, changed, aligned)

    def _start(self, images: list[CameraImage]) -> UpdateResult:
        """First pass: keep the largest group of cameras that really share a view."""
        images = images[:MAX_VIEWS]
        solo = len(images) == 1
        views = self.model.infer([i.image for i in images])
        for img, view in zip(images, views, strict=True):
            view.blocked = people_mask(view.depth.shape, img.people)
        # Blurred or blank images can't start a map.
        usable = [i for i, v in enumerate(views) if v.sharpness() >= MIN_SHARPNESS]
        if not usable:
            return UpdateResult({}, aligned=False)
        images, views = [images[i] for i in usable], [views[i] for i in usable]
        n = len(images)
        linked: dict[int, set[int]] = {i: set() for i in range(n)}
        evidence: dict[int, MatchEvidence] = {}
        for i in range(n):
            for j in range(i + 1, n):
                e = match_evidence(views[i], views[j])
                if e.matched:
                    linked[i].add(j)
                    linked[j].add(i)
                    evidence.setdefault(i, e)
                    evidence.setdefault(j, e)
        group = max(
            (_component(linked, i) for i in range(n)),
            key=lambda g: (len(g), max(views[i].sharpness() for i in g)),
        )
        if len(group) == 1:
            # Solved together with unrelated cameras, its geometry may be off: redo it alone.
            only = next(iter(group))
            if not solo:
                blocked = views[only].blocked
                views[only] = self.model.infer([images[only].image])[0]
                views[only].blocked = blocked
        for i in sorted(group):
            device = images[i].device_id
            self._add_keyframe(device, views[i], None)
            self.placements[device] = Placement(
                views[i], evidence.get(i), {images[j].device_id for j in linked[i] if images[j].device_id != device}
            )
        logger.info("3D map started from %s", ", ".join(images[i].device_id for i in sorted(group)))
        return UpdateResult(dict(self.placements), True)

    def _choose_anchors(self, images: list[CameraImage]) -> list[Keyframe]:
        room = max(1, MAX_VIEWS - len(images))
        settled = True
        recent: list[Keyframe] = []
        chosen: list[int] = []
        ranked: list[list[int]] = []
        for img in images:
            device = img.device_id
            p = self.placements.get(device)
            if p is None:
                # Position unknown: start from the keyframes that look most like it.
                settled = False
                likeness = self._likeness(img.image)
                chosen += [i for i in sorted(range(len(likeness)), key=lambda i: -likeness[i])[:4] if i not in chosen]
                continue
            if p.moving or p.misses:
                # Follow a moving phone from its own previous image as well; stored
                # keyframes alone may be too far from where it is now.
                settled = False
                recent.append(Keyframe(device, p.view, 0.0))
            pts = p.view.points()[::12, ::12].reshape(-1, 3)
            scores = [float(overlap_mask(pts, k.view)[0].mean()) for k in self.keyframes]
            ranked.append(sorted(range(len(scores)), key=lambda i: -scores[i]))
        for rank in range(2):
            for order in ranked:
                if rank < len(order) and order[rank] not in chosen:
                    chosen.append(order[rank])
        chosen = chosen[: max(1, room - len(recent))]
        # While a small map is growing, solve with every keyframe so its geometry keeps improving.
        if not settled and len(self.keyframes) + len(recent) <= room:
            chosen += [i for i in range(len(self.keyframes)) if i not in chosen]
        return [self.keyframes[i] for i in chosen] + recent[: max(0, room - len(chosen))]

    def _likeness(self, image: Image.Image) -> list[int]:
        """Distinctive features each keyframe shares with an image."""
        probe = View.of_image(image)
        return [feature_matches(probe, k.view)[0].shape[0] for k in self.keyframes]

    @staticmethod
    def _align(solved: list[View], anchors: list[Keyframe]) -> tuple[Similarity, float]:
        src, dst, spread, stored, fresh = [], [], [], [], []
        for view, key in zip(solved, anchors, strict=True):
            use = key.view.solid()[::7, ::7]
            world = key.view.points()[::7, ::7][use]
            src.append(view.points()[::7, ::7][use])
            dst.append(world)
            spread.append(np.linalg.norm(world - key.view.c2w[:3, 3], axis=1))
            stored.append(key.view.depth[::7, ::7][use])
            fresh.append(view.depth[::7, ::7][use])
        a, b, r = np.concatenate(src), np.concatenate(dst), np.concatenate(spread)
        if len(a) < 50:
            return Similarity.identity(), np.inf
        return fit_similarity_robust(a, b, r, scale=depth_scale(stored, fresh))

    def _place(self, device: str, view: View, anchors: list[Keyframe], aligned: bool) -> Placement | None:
        pts = view.points()[::12, ::12].reshape(-1, 3)
        order = sorted(anchors, key=lambda k: -float(overlap_mask(pts, k.view)[0].mean()))
        best: MatchEvidence | None = None
        by: Keyframe | None = None
        for key in order[:2] if aligned else []:
            best, by = match_evidence(view, key.view), key
            if best.matched:
                break
        if best is None or not best.matched:
            rescued = self._rescue(device, view)
            if rescued is not None:
                view, best, by = rescued
        before = self.placements.get(device)
        if best is None or not best.matched:
            self._candidates.pop(device, None)
            if before is None or before.misses + 1 >= LOST_AFTER:
                return None
            before.misses += 1
            return before
        moving = True
        reach = float(np.median(view.depth))
        if before is None:
            # One lucky match could put a camera from another room on the map.
            first = self._candidates.pop(device, None)
            sure = best.features >= SURE_FEATURES
            if not sure and (
                first is None
                or np.linalg.norm(first[:3, 3] - view.c2w[:3, 3]) > 0.5 * reach
                or rotation_angle(first[:3, :3].T @ view.c2w[:3, :3]) > 35
            ):
                self._candidates[device] = view.c2w
                return None
        else:
            shift = np.linalg.norm(view.c2w[:3, 3] - before.view.c2w[:3, 3]) / reach
            turn = rotation_angle(before.view.c2w[:3, :3].T @ view.c2w[:3, :3])
            unchanged = unchanged_share(before.view, view)
            # A nearly identical picture means the camera didn't move, however far
            # the network's guess jumped (walking cameras stay below ~0.85).
            same_picture = unchanged > SAME_PICTURE or (shift < 0.2 and turn < 12 and unchanged > 0.6)
            if same_picture or (shift < STILL_DISTANCE and turn < STILL_DEGREES):
                # Standing still: hold the pose (tiny estimate jitter would shake everything).
                moving = False
                view = view.moved(_blend_pose(before.view.c2w, view.c2w, 0.1))
        stored = by if by is not None and by.serial >= 0 else None
        return Placement(view, best, before.matched_with if before else set(), 0, moving, stored)

    def _rescue(self, device: str, view: View) -> tuple[View, MatchEvidence, Keyframe | None] | None:
        """The network placed this image wrongly (fast turns do that). Compute the
        position from features shared with known images instead."""
        known = [k.view for k in self.keyframes]
        last = self._last_view.get(device)
        if last is not None:
            known.append(last)
        shared = [len(feature_matches(view, v)[0]) for v in known]
        order = np.argsort(shared)[::-1]
        best = [known[i] for i in order[:4] if shared[i] >= 8]
        found = locate_by_features(view, best) if best else None
        if found is None:
            return None
        c2w, scale, features = found
        view = view.moved(c2w, scale)
        key = self.keyframes[order[0]] if order[0] < len(self.keyframes) else None
        return view, MatchEvidence(features, features, 0.0, 0.0), key

    @staticmethod
    def _find_shared_views(placed: dict[str, Placement]) -> None:
        """Which placed cameras look at the same surfaces (shown as "matched with")."""
        for a, pa in placed.items():
            pts = pa.view.points()[::10, ::10].reshape(-1, 3)
            pa.matched_with = {
                b for b, pb in placed.items() if b != a and overlap_mask(pts, pb.view, 0.12)[0].mean() > 0.08
            }

    # --- keyframes --------------------------------------------------------------------
    def _maybe_refresh(self, placed: dict[str, Placement]) -> bool:
        """A still camera replaces its own keyframe, so moved things update in the map."""
        now, changed = self.clock(), False
        for device, p in placed.items():
            if p.moving:
                continue
            for key in self.keyframes:
                if key.device_id != device or now - key.at < REFRESH_SECONDS:
                    continue
                reach = float(np.median(key.view.depth))
                if (
                    np.linalg.norm(key.view.c2w[:3, 3] - p.view.c2w[:3, 3]) > 2 * STILL_DISTANCE * reach
                    or rotation_angle(key.view.c2w[:3, :3].T @ p.view.c2w[:3, :3]) > 2 * STILL_DEGREES
                    or p.view.depth.shape != key.view.depth.shape
                    or p.view.sharpness() < MIN_SHARPNESS
                    or p.view.blocked_share() > key.view.blocked_share() + 0.02  # someone stands in the way
                ):
                    continue
                # Keep pose, lens and scale; take only the new depth. Repeated refreshes can't drift.
                fresh = View(p.view.image, p.view.depth.copy(), p.view.conf, key.view.k, key.view.c2w, p.view.blocked)
                fresh.depth *= float(np.median(key.view.depth / np.maximum(fresh.depth, 1e-9)))
                key.view, key.at, changed = fresh, now, True
        return changed

    def _maybe_extend(
        self, placed: dict[str, Placement], anchors: list[Keyframe], solved: list[View], fit: Similarity | None
    ) -> bool:
        changed = False
        for device, p in placed.items():
            if p.view.sharpness() < MIN_SHARPNESS:
                continue
            grid = p.view.solid()[::8, ::8]
            pts = p.view.points()[::8, ::8][grid]
            if len(pts) < 100:
                continue
            covered = np.zeros(len(pts), bool)
            for key in self.keyframes:
                covered |= overlap_mask(pts, key.view, 0.12)[0]
            if covered.mean() >= NEW_KEYFRAME_COVERAGE:
                continue
            if not changed and fit is not None and all(any(k is a for a in anchors) for k in self.keyframes):
                # This pass saw the whole map: adopt its jointly solved geometry.
                for key, view in zip(anchors, solved, strict=True):
                    if not any(key is k for k in self.keyframes):
                        continue
                    blocked, image = key.view.blocked, key.view
                    key.view = View(
                        image.image, view.depth * fit.scale, view.conf, view.k, fit.pose(view.c2w), blocked, image._cache
                    )
                    self._rescale_links(key.serial, float(np.median(key.view.depth / np.maximum(image.depth, 1e-9))))
                # The ties described the old geometry; this pass replaced it.
                views = {k.serial: k.view for k in self.keyframes}
                self._ties = {(a, b): tie(views[a], views[b], t.weight) for (a, b), t in self._ties.items()}
            if len(self.keyframes) >= MAX_KEYFRAMES:
                self._drop_most_redundant()
            self._add_keyframe(device, p.view, p.placed_by)
            changed = True
            logger.info("3D map: %s added keyframe %d", device, len(self.keyframes))
        return changed

    def _drop_most_redundant(self) -> None:
        """Make room by losing as little of the room as possible: the keyframe whose
        surfaces the others cover best goes, not simply the oldest."""
        covered = []
        for a in self.keyframes:
            pts = a.view.points()[::16, ::16][a.view.solid()[::16, ::16]]
            seen = np.zeros(len(pts), bool)
            for b in self.keyframes:
                if b is not a:
                    seen |= overlap_mask(pts, b.view, 0.12)[0]
            covered.append(float(seen.mean()) if len(pts) else 1.0)
        gone = self.keyframes.pop(int(np.argmax(covered))).serial
        for table in (self._links, self._ties, self._failed):
            for pair in [pair for pair in table if gone in pair]:
                del table[pair]

    def _add_keyframe(self, device: str, view: View, placed_by: Keyframe | None) -> None:
        """Store a keyframe, tied to the keyframe whose match placed it: that is
        the measurement loop closing must keep while it bends the rest of the map
        into agreement. Without one (placed from the camera's own last image),
        a looser tie to the previous keyframe keeps it from being left behind.
        Tying every keyframe to the previous one as well made a lap worse in an
        offline test (freiburg1_room, median 25 instead of 21 cm): it adds the
        drift back as if it were a measurement."""
        key = Keyframe(device, view, self.clock(), next(self._serials))
        previous = self.keyframes[-1] if self.keyframes else None
        self.keyframes.append(key)
        if placed_by is not None and any(k is placed_by for k in self.keyframes):
            self._ties[(placed_by.serial, key.serial)] = tie(placed_by.view, view, 1.0)
        elif previous is not None:
            self._ties[(previous.serial, key.serial)] = tie(previous.view, view, PREVIOUS_TIE)

    def _link_pass(self, pass_views: dict[int, View]) -> None:
        """Keyframes that a network pass solved together and that really share a
        view get a link: the network's poses within one pass agree well (median
        2 deg on TUM freiburg1_room), even after the map itself has drifted.
        Each pair is checked once (time-limited), so this costs little."""
        members = [k for k in self.keyframes if id(k) in pass_views]
        started = time.perf_counter()
        for a, b in itertools.combinations(members, 2):
            pair = (a.serial, b.serial)
            if pair in self._links or self._failed.get(pair, 0) >= LINK_TRIES:
                continue
            if time.perf_counter() - started > LINK_SECONDS:
                break
            sa, sb = pass_views[id(a)], pass_views[id(b)]
            if match_evidence(sa, sb).matched:
                self._links[pair] = solved_link(a.view, sa, b.view, sb)
            else:
                self._failed[pair] = self._failed.get(pair, 0) + 1

    def _rescale_links(self, serial: int, factor: float) -> None:
        """A keyframe's depth units changed: its side of every link changes with it."""
        for table in (self._links, self._ties):
            for (a, b), link in table.items():
                if a == serial:
                    link.a = link.a * factor
                if b == serial:
                    link.b = link.b * factor

    def _close_loops(self) -> bool:
        """Re-balance all keyframes when new links arrived (at most every
        ADJUST_SECONDS). Cameras placed on the map move along with the keyframe
        nearest to them, so nothing jumps on screen."""
        now = self.clock()
        if len(self._links) <= self._linked_at_adjust or now - self._adjusted_at < ADJUST_SECONDS:
            return False
        self._linked_at_adjust, self._adjusted_at = len(self._links), now
        started = time.perf_counter()
        index = {k.serial: i for i, k in enumerate(self.keyframes)}
        links = [
            (index[a], index[b], link)
            for table in (self._ties, self._links)
            for (a, b), link in table.items()
            if a in index and b in index
        ]
        fits = adjust([k.view for k in self.keyframes], links)
        moves, before = [], np.array([k.view.c2w[:3, 3] for k in self.keyframes])
        for key, fit in zip(self.keyframes, fits, strict=True):
            old = key.view.c2w
            moves.append(Similarity(1.0, old[:3, :3], old[:3, 3]).inverse().then(fit))
            c2w = np.eye(4)
            c2w[:3, :3], c2w[:3, 3] = fit.rotation, fit.translation
            key.view = key.view.moved(c2w, fit.scale)
            self._rescale_links(key.serial, fit.scale)

        def follow(c2w: np.ndarray) -> Similarity:
            return moves[int(np.argmin(np.linalg.norm(before - c2w[:3, 3], axis=1)))]

        for p in self.placements.values():
            move = follow(p.view.c2w)
            p.view = p.view.moved(move.pose(p.view.c2w), move.scale)
        for device, view in self._last_view.items():
            move = follow(view.c2w)
            self._last_view[device] = view.moved(move.pose(view.c2w), move.scale)
        for device, c2w in self._candidates.items():
            self._candidates[device] = follow(c2w).pose(c2w)
        self.adjust_ms = (time.perf_counter() - started) * 1000
        logger.info("3D map: loop closing over %d links took %.0f ms", len(links), self.adjust_ms)
        return True

    # --- output -----------------------------------------------------------------------
    def surface(self) -> Surface:
        """One smooth surface from all keyframes (map frame), people left out.

        Every keyframe's depth map becomes a triangle mesh. Where several see the
        same spot only the closest (most detailed) one is kept, and anything a
        newer keyframe sees straight through is dropped."""
        self.triangles_by_device.clear()
        vertices, colors, triangles = [], [], []
        offset = 0
        for i, key in enumerate(self.keyframes):
            view = key.view
            depth = smooth_depth(view.depth)
            grid = np.s_[SURFACE_STEP // 2 :: SURFACE_STEP, SURFACE_STEP // 2 :: SURFACE_STEP]
            use = view.solid()[grid].copy()
            pts = unproject(depth, view.k, view.c2w)[grid]
            own = depth[grid]
            duplicate = np.zeros(use.shape, bool)
            for j, other in enumerate(self.keyframes):
                if i == j:
                    continue
                u, v, z = project(pts, other.view.k, other.view.c2w)
                seen = in_frame(u, v, z, other.view.depth.shape) & sample(other.view.solid(), u, v)
                if not seen.any():
                    continue
                measured = sample(other.view.depth, u, v)
                better = (z < 0.9 * own) | ((z < 1.11 * own) & (j > i))
                duplicate |= seen & better & (np.abs(measured / np.maximum(z, 1e-9) - 1) < 0.1)
                if other.at >= key.at:
                    use &= ~(seen & (measured > 1.18 * z))
            keep = use & _grow(drop_scraps(use & ~duplicate))  # one cell of overlap hides the seams
            tri = grid_triangles(keep, own)
            if not len(tri):
                continue
            used, tri = np.unique(tri, return_inverse=True)
            vertices.append(pts.reshape(-1, 3)[used])
            colors.append(view.image[grid].reshape(-1, 3)[used])
            triangles.append(tri.reshape(-1, 3) + offset)
            counts = self.triangles_by_device
            counts[key.device_id] = counts.get(key.device_id, 0) + tri.size // 3
            offset += len(used)
        if not vertices:
            return Surface(np.zeros((0, 3)), np.zeros((0, 3), np.uint8), np.zeros((0, 3), np.int64))
        return Surface(np.concatenate(vertices), np.concatenate(colors), np.concatenate(triangles))

    def camera_poses(self) -> list[np.ndarray]:
        return [k.view.c2w for k in self.keyframes]


def unchanged_share(a: View, b: View) -> float:
    """Share of pixels that look the same: high when the camera itself didn't
    move, even if someone walks through the picture."""
    if a.image.shape != b.image.shape:
        return 0.0
    ga, gb = a.gray()[4::8, 4::8].astype(np.int16), b.gray()[4::8, 4::8].astype(np.int16)
    return float((np.abs(ga - gb - np.median(ga - gb)) < 14).mean())


def smooth_depth(depth: np.ndarray) -> np.ndarray:
    """Flatten small ripples without rounding off object edges."""
    import cv2

    middle = float(np.median(depth))
    d = cv2.bilateralFilter((depth / middle).astype(np.float32), 9, 0.04, 5)
    return d.astype(np.float64) * middle


def grid_triangles(keep: np.ndarray, depth: np.ndarray, max_jump: float = 0.07) -> np.ndarray:
    """Two triangles per grid cell whose corners are all kept and lie on one surface."""
    h, w = keep.shape
    index = np.arange(h * w).reshape(h, w)
    corners = [np.s_[:-1, :-1], np.s_[:-1, 1:], np.s_[1:, :-1], np.s_[1:, 1:]]
    ok = np.logical_and.reduce([keep[c] for c in corners])
    d = np.stack([depth[c] for c in corners])
    ok &= d.max(0) - d.min(0) < max_jump * d.min(0)
    a, b, c, e = (index[x][ok] for x in corners)
    return np.concatenate([np.stack([a, c, b], 1), np.stack([b, c, e], 1)])


def drop_scraps(mask: np.ndarray, smallest: int = 60) -> np.ndarray:
    """Remove small isolated patches, which would float around as debris."""
    import cv2

    _, labels, stats, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), connectivity=4)
    big = stats[:, cv2.CC_STAT_AREA] >= smallest
    big[0] = False
    return big[labels]


def _grow(mask: np.ndarray) -> np.ndarray:
    p = np.pad(mask, 1)
    return p[1:-1, 1:-1] | p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:]


def people_mask(
    shape: tuple[int, ...], boxes: list[tuple[float, float, float, float]], margin: float = 0.06
) -> np.ndarray:
    """Pixels covered by people (with a margin). They never enter the map."""
    h, w = shape[:2]
    mask = np.zeros((h, w), bool)
    for x, y, bw, bh in boxes:
        x0, x1 = (x - margin * bw) * w, (x + bw * (1 + margin)) * w
        y0, y1 = (y - margin * bh) * h, (y + bh * (1 + margin)) * h
        mask[max(0, int(y0)) : max(0, int(np.ceil(y1))), max(0, int(x0)) : max(0, int(np.ceil(x1)))] = True
    return mask


def _merge(parts: list[UpdateResult]) -> UpdateResult:
    """One result for several passes: aligned if any pass aligned."""
    out = UpdateResult({}, aligned=False)
    for part in parts:
        out.placed.update(part.placed)
        out.map_changed |= part.map_changed
        out.aligned |= part.aligned
    return out


def _component(links: dict[int, set[int]], start: int) -> set[int]:
    seen, todo = {start}, [start]
    while todo:
        for n in links[todo.pop()] - seen:
            seen.add(n)
            todo.append(n)
    return seen


def _blend_pose(a: np.ndarray, b: np.ndarray, t: float) -> np.ndarray:
    out = np.eye(4)
    u, _, vt = np.linalg.svd((1 - t) * a[:3, :3] + t * b[:3, :3])
    out[:3, :3] = u @ vt
    out[:3, 3] = (1 - t) * a[:3, 3] + t * b[:3, 3]
    return out
