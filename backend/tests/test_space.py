"""3D space: geometry, cross-camera merging, tracking and the API.

The network itself isn't loaded here (CI has no PyTorch); a synthetic room with
known answers stands in for it."""

from __future__ import annotations

import struct

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject
from app.services.space import objects as obj
from app.services.space.geometry import (
    MatchEvidence,
    Similarity,
    estimate_up,
    fit_similarity_robust,
    floor_level,
    project,
    scale_from_sizes,
    unproject,
    upright_rotation,
)
from app.services.space.geometry_model import View
from app.services.space.mapper import Keyframe, SpaceMap, Surface, grid_triangles, people_mask
from app.services.space.space_service import pack_surface

K = np.array([[300.0, 0, 160], [0, 300.0, 120], [0, 0, 1]])


def rotation(axis: list[float], degrees: float) -> np.ndarray:
    a = np.asarray(axis, float) / np.linalg.norm(axis)
    c = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    t = np.radians(degrees)
    return np.eye(3) + np.sin(t) * c + (1 - np.cos(t)) * c @ c


def looking_down(height: float = 1.5, pitch: float = 35, x: float = 0.0) -> np.ndarray:
    """A camera in the space frame (y up) facing -z, tilted down."""
    pose = np.eye(4)
    pose[:3, :3] = rotation([1, 0, 0], -pitch) @ np.diag([1.0, -1.0, -1.0])
    pose[:3, 3] = [x, height, 0]
    return pose


def floor_view(pose: np.ndarray) -> View:
    """What a camera sees of an empty floor at y = 0."""
    ray = unproject(np.ones((240, 320)), K, pose) - pose[:3, 3]
    depth = np.where(ray[..., 1] < -0.05, -pose[1, 3] / np.minimum(ray[..., 1], -0.05), 30.0)
    return View(np.zeros((240, 320, 3), np.uint8), depth, np.ones((240, 320)), K, pose)


def sighting(name: str, x: float, z: float, camera: str, confidence: float = 0.6, y: float = 0.0) -> obj.Sighting:
    size = np.array(obj.TYPICAL_SIZE.get(name, (0.48, 1.7, 0.3)))
    return obj.Sighting(name, confidence, np.array([x, y, z]), size, 0.0, 2.0, {camera})


def test_project_undoes_unproject():
    pose = looking_down()
    depth = np.full((240, 320), 2.5)
    u, v, z = project(unproject(depth, K, pose), K, pose)
    rows, cols = np.mgrid[0:240, 0:320] + 0.5
    assert np.allclose(u, cols) and np.allclose(v, rows) and np.allclose(z, 2.5)


def test_alignment_recovers_the_transform_despite_outliers():
    rng = np.random.default_rng(0)
    truth = Similarity(2.3, rotation([1, 2, 3], 40), np.array([0.5, -1, 2]))
    src = rng.normal(size=(600, 3))
    dst = truth.points(src)
    dst[:120] += rng.normal(scale=3, size=(120, 3))  # someone walked through
    fit, error = fit_similarity_robust(src, dst, np.full(600, 4.0))
    assert fit.scale == pytest.approx(2.3, rel=1e-3) and error < 1e-3
    assert np.allclose(fit.then(fit.inverse()).points(src), src)


def test_alignment_takes_scale_from_depth_when_poses_disagree():
    # Two stored keyframes; the network re-solves them at half the size, but puts
    # the second camera 40 cm off. The depth still says "half": the map must not
    # grow or shrink because of the pose error.
    poses = [looking_down(x=0.0), looking_down(x=1.0)]
    anchors = [Keyframe("a", floor_view(p), 0.0) for p in poses]
    network = Similarity(0.5, rotation([0, 1, 0], 30), np.array([2.0, 0, 1]))
    solved = []
    for n, key in enumerate(anchors):
        pose = network.pose(key.view.c2w)
        pose[:3, 3] += [0.2 * n, 0, 0]  # the disagreement, in network units
        solved.append(key.view.moved(pose, 0.5))
    fit, _ = SpaceMap._align(solved, anchors)
    assert fit.scale == pytest.approx(2.0, rel=1e-3)


def test_gravity_and_floor_from_a_tilted_camera():
    pose = looking_down(pitch=40)
    points = floor_view(pose).points()[130:].reshape(-1, 3)
    tilt = rotation([0.3, 0.2, 1], 25)  # the map frame is tilted arbitrarily
    camera = np.eye(4)
    camera[:3, :3] = tilt @ pose[:3, :3]
    camera[:3, 3] = tilt @ pose[:3, 3]
    up, share = estimate_up(points @ tilt.T, [camera])
    assert share > 0.5
    assert np.degrees(np.arccos(up @ tilt[:, 1])) < 1
    upright = (points @ tilt.T) @ upright_rotation(up, camera[:3, 2]).T
    assert abs(floor_level(upright[:, 1])) < 0.05


def test_scale_ignores_one_wrong_label():
    # Everything is measured at half size except a misdetected "monitor".
    seen = [("laptop", 0.165, 0.9), ("mug", 0.06, 0.8), ("keyboard", 0.2, 0.7), ("monitor", 0.05, 0.4)]
    scale, votes = scale_from_sizes(seen)
    assert votes == 4 and scale == pytest.approx(2.0, rel=0.1)
    assert scale_from_sizes([("chair", 1.0, 0.9)]) == (None, 0)


def test_unrelated_cameras_are_not_matched():
    # Values measured on unrelated rooms must be rejected, real ones accepted.
    assert not MatchEvidence(2, 86, 0.03, -0.04).matched
    assert not MatchEvidence(0, 26, 0.02, -0.54).matched
    assert MatchEvidence(54, 100, 0.54, 0.45).matched
    assert MatchEvidence(0, 64, 0.33, 0.10).matched  # no features, but surfaces agree


def test_detection_is_placed_where_it_really_is():
    pose = looking_down()
    view = floor_view(pose)
    u, v, _ = project(np.array([0.2, 0.05, -2.0]), K, pose)
    box = BoundingBox(x=u / 320 - 0.02, y=v / 240 - 0.03, width=0.04, height=0.06)
    s = obj.lift(DetectedObject(name="mug", confidence=0.8, bounding_box=box), view, "a")
    assert s is not None and s.kind == "item"
    assert np.linalg.norm((s.position - [0.2, 0, -2.0])[[0, 2]]) < 0.15
    assert s.position[1] >= 0


def test_two_cameras_make_one_object_but_neighbours_stay_apart():
    merged = obj.merge_sightings(
        [
            [sighting("mug", 0, 0, "a"), sighting("mug", 0.6, 0, "a")],
            [sighting("mug", 0.05, 0.03, "b")],
        ]
    )
    assert len(merged) == 2
    both = next(s for s in merged if len(s.cameras) == 2)
    assert both.cameras == {"a", "b"} and both.confidence > 0.6


def test_one_camera_never_merges_its_own_detections():
    assert len(obj.merge_sightings([[sighting("person", 0, 0, "a"), sighting("person", 0.3, 0, "a")]])) == 2


def test_person_keeps_id_and_shows_walking_direction():
    tracker, ids = obj.Tracker(), set()
    for i in range(12):
        tracks = tracker.update([sighting("person", 0.25 * i, -2, "a")], [], now=10 + 0.25 * i)
        ids |= {t.id for t in tracks}
    assert len(ids) == 1
    assert tracks[0].velocity[0] == pytest.approx(1.0, abs=0.2)
    assert tracker.update([], [], now=20) == []  # left: no ghost stays behind


def test_item_stays_when_nobody_looks_and_goes_when_its_spot_is_empty():
    tracker = obj.Tracker()
    for i in range(3):
        tracker.update([sighting("mug", 0, -2, "a")], [], now=i)
    away = floor_view(looking_down(x=40))
    for i in range(20):
        tracks = tracker.update([], [away], now=10 + i)
    assert [t.visible for t in tracks] == [False]  # remembered where it was last seen
    for i in range(8):
        tracks = tracker.update([], [floor_view(looking_down())], now=40 + i)
    assert tracks == []


def test_chair_faces_its_table_from_outside():
    table = obj.Sighting("table", 0.9, np.zeros(3), np.array([1.4, 0.75, 0.8]), 0.0, 2.0, {"a"})
    chair = sighting("chair", 0.1, 0.35, "a")  # measured slightly inside the tabletop
    obj.face_tables([table, chair])
    assert chair.position[2] > 0.4
    assert np.cos(chair.yaw) == pytest.approx(-1, abs=1e-6)  # front points at the table


def test_people_are_masked_out_of_the_map():
    view = floor_view(looking_down())
    view.blocked = people_mask(view.depth.shape, [(0.25, 0.5, 0.5, 0.5)])
    solid = view.solid()
    assert not solid[130:, 90:230].any() and solid[200, 20]


def test_surface_has_no_triangles_across_depth_jumps():
    depth = np.ones((6, 6))
    depth[:, 3:] = 2
    tri = grid_triangles(np.ones((6, 6), bool), depth)
    assert len(tri) == 2 * 5 * 4  # the column of cells over the jump is missing


def test_surface_binary_layout():
    data = pack_surface(Surface(np.ones((4, 3)), np.full((4, 3), 7, np.uint8), np.array([[0, 1, 2]])))
    assert struct.unpack("<II", data[:8]) == (4, 1)
    assert len(data) == 8 + 4 * 12 + 1 * 12 + 4 * 3


def test_api_is_off_without_the_detector(client: TestClient):
    body = client.get("/api/space").json()
    assert body["status"] == "off" and "VISION_MODE" in body["message"]
    surface = client.get("/api/space/surface")
    assert surface.status_code == 200 and surface.content == b""
    assert client.delete("/api/space").status_code == 204
