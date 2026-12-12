"""Loop closing: keyframes of one lap must agree with each other.

Synthetic cameras on a ring stand in for a walk around a room; their links are
built from known geometry, then the poses are bent the way drift bends them."""

from __future__ import annotations

import numpy as np
import pytest

from app.services.space.adjust import Link, adjust, link, solved_link, tie
from app.services.space.geometry import Similarity, fit_similarity, rotation_angle, unproject
from app.services.space.geometry_model import View
from app.services.space.mapper import Placement, SpaceMap

K = np.array([[300.0, 0, 160], [0, 300.0, 120], [0, 0, 1]])


def rotation(axis: list[float], degrees: float) -> np.ndarray:
    a = np.asarray(axis, float) / np.linalg.norm(axis)
    c = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    t = np.radians(degrees)
    return np.eye(3) + np.sin(t) * c + (1 - np.cos(t)) * c @ c


def ring(n: int = 16, radius: float = 0.5) -> list[np.ndarray]:
    """Cameras walking a circle, looking outward at the walls."""
    poses = []
    for i in range(n):
        angle = 2 * np.pi * i / n
        pose = np.eye(4)
        pose[:3, :3] = rotation([0, 1, 0], np.degrees(angle))
        pose[:3, 3] = [radius * np.sin(angle), 0, radius * np.cos(angle)]
        poses.append(pose)
    return poses


def view_at(pose: np.ndarray, depth: float = 2.0) -> View:
    shape = (240, 320)
    return View(np.zeros((*shape, 3), np.uint8), np.full(shape, depth), np.ones(shape), K, pose.copy())


def wall_link(rng, poses, scales, i: int, j: int) -> Link:
    """Points seen by cameras i and j, in each one's own axes and depth units."""
    middle = (poses[i][:3, 2] + poses[j][:3, 2]) / 2
    points = poses[i][:3, 3] + 2.5 * middle + rng.normal(scale=0.4, size=(40, 3))

    def own(k: int) -> np.ndarray:
        return (points - poses[k][:3, 3]) @ poses[k][:3, :3] / scales[k]

    return Link(own(i), own(j))


def drifted(poses: list[np.ndarray], degrees: float, step: float) -> list[np.ndarray]:
    """Each camera turned and shifted a bit more than the one before: a lap that doesn't close."""
    out = []
    for i, pose in enumerate(poses):
        bend = np.eye(4)
        bend[:3, :3] = rotation([0, 1, 0], degrees * i)
        bend[:3, 3] = [step * i, 0, 0]
        out.append(bend @ pose)
    return out


def position_error(found: list[np.ndarray], truth: list[np.ndarray]) -> float:
    a, b = np.array(found), np.array([p[:3, 3] for p in truth])
    fit = fit_similarity(a, b)
    return float(np.linalg.norm(fit.points(a) - b, axis=1).max())


def test_a_drifted_lap_closes():
    rng = np.random.default_rng(0)
    truth = ring()
    n = len(truth)
    scales = np.exp(rng.normal(scale=0.1, size=n))
    scales[0] = 1.0
    links = [(i, (i + d) % n, wall_link(rng, truth, scales, i, (i + d) % n)) for i in range(n) for d in (1, 2)]
    start = drifted(truth, 1.5, 0.02)
    views = [view_at(p) for p in start]
    assert position_error([p[:3, 3] for p in start], truth) > 0.15
    fits = adjust(views, links)
    assert position_error([f.translation for f in fits], truth) < 0.01
    # Every camera's depth units are found too, and the map keeps the first one's scale.
    assert np.allclose([f.scale for f in fits], scales, rtol=0.01)
    assert np.allclose(fits[0].translation, start[0][:3, 3]) and fits[0].scale == pytest.approx(1.0)


def test_one_wrong_link_does_not_bend_the_lap():
    rng = np.random.default_rng(1)
    truth = ring()
    n = len(truth)
    scales = np.ones(n)
    links = [(i, (i + d) % n, wall_link(rng, truth, scales, i, (i + d) % n)) for i in range(n) for d in (1, 2)]
    wrong = wall_link(rng, truth, scales, 3, 4)
    links.append((3, 11, Link(wrong.a, wrong.b)))  # a coincidence: 3 and 11 look the other way
    fits = adjust([view_at(p) for p in drifted(truth, 1.0, 0.01)], links)
    assert position_error([f.translation for f in fits], truth) < 0.03


def test_views_without_links_stay_put():
    poses = ring(4)
    views = [view_at(p) for p in poses]
    fits = adjust(views, [(0, 1, tie(views[0], views[1], 1.0))])
    for f, p in zip(fits[2:], poses[2:], strict=True):
        assert np.allclose(f.translation, p[:3, 3]) and np.allclose(f.rotation, p[:3, :3])


def test_tie_keeps_the_current_relative_pose():
    a, b = view_at(ring()[0]), view_at(ring()[1], depth=3.0)
    t = tie(a, b, 0.5)
    world_a = t.a @ a.c2w[:3, :3].T + a.c2w[:3, 3]
    world_b = t.b @ b.c2w[:3, :3].T + b.c2w[:3, 3]
    assert np.allclose(world_a, world_b) and t.weight == 0.5


def test_solved_link_brings_a_pass_into_each_keyframes_units():
    """A pass sees both keyframes in its own frame and scale; the link must
    describe the true relative pose in the stored keyframes' depth units."""
    truth = ring(8)
    a, b = view_at(truth[0], 2.0), view_at(truth[1], 2.0)
    b.depth = b.depth * 1.3  # b was stored in other units
    frame = Similarity(0.5, rotation([1, 2, 3], 40), np.array([1.0, -2, 0.5]))  # the pass's own frame
    sa = view_at(frame.pose(truth[0]), 2.0 * 0.5)
    sb = view_at(frame.pose(truth[1]), 2.0 * 0.5)
    found = solved_link(a, sa, b, sb)
    world_a = found.a @ truth[0][:3, :3].T + truth[0][:3, 3]
    world_b = (found.b / 1.3) @ truth[1][:3, :3].T + truth[1][:3, 3]
    assert np.allclose(world_a, world_b)


def test_featureless_views_give_no_link():
    assert link(view_at(ring()[0]), view_at(ring()[1])) is None


def test_loop_closing_moves_keyframes_and_cameras_together():
    truth = ring(6)
    space = SpaceMap(model=None, clock=lambda: 100.0)
    for p in drifted(truth, 3.0, 0.03):
        space._add_keyframe("phone", view_at(p), space.keyframes[-1] if space.keyframes else None)
    # A pass saw the last and the first keyframe together, where they really are.
    first, last = space.keyframes[0], space.keyframes[-1]
    true_last = view_at(truth[-1])
    space._links[(first.serial, last.serial)] = tie(first.view, true_last, 1.0)
    camera = view_at(last.view.c2w)
    camera.c2w[:3, 3] += last.view.c2w[:3, 2] * 0.1  # a little in front of the last keyframe
    space.placements["phone"] = Placement(camera, None)
    relative = np.linalg.inv(last.view.c2w) @ camera.c2w
    assert space._close_loops()
    assert space.adjust_ms is not None
    # The camera kept its place relative to the keyframe it was nearest to
    # (in that keyframe's new depth units).
    scale = float(np.median(last.view.depth)) / 2.0
    now = np.linalg.inv(last.view.c2w) @ space.placements["phone"].view.c2w
    assert rotation_angle(now[:3, :3].T @ relative[:3, :3]) < 1e-4
    assert np.allclose(now[:3, 3], relative[:3, 3] * scale, atol=1e-6)
    assert np.median(space.placements["phone"].view.depth) == pytest.approx(2.0 * scale)
    # The lap closed: the last keyframe moved toward where it really is.
    before = np.linalg.norm(drifted(truth, 3.0, 0.03)[-1][:3, 3] - truth[-1][:3, 3])
    assert np.linalg.norm(last.view.c2w[:3, 3] - truth[-1][:3, 3]) < 0.5 * before
    # Nothing new: no second run.
    assert not space._close_loops()
