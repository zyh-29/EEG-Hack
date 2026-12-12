"""Keyframe map: how cameras are grouped into network passes, and still cameras.

The network isn't loaded here; a stand-in returns fixed geometry and the
alignment check is told which passes the map accepts."""

from __future__ import annotations

import numpy as np
import pytest
from PIL import Image

from app.services.space import mapper as mapper_module
from app.services.space.geometry import MatchEvidence, Similarity
from app.services.space.geometry_model import View
from app.services.space.mapper import CameraImage, Keyframe, Placement, SpaceMap

K = np.array([[300.0, 0, 160], [0, 300.0, 120], [0, 0, 1]])


class FakeModel:
    def __init__(self) -> None:
        self.passes: list[int] = []

    def infer(self, images: list[Image.Image]) -> list[View]:
        self.passes.append(len(images))
        return [View(np.zeros((240, 320, 3), np.uint8), np.ones((240, 320)), np.ones((240, 320)), K, np.eye(4)) for _ in images]


def mapper(aligns_with_cameras: int) -> tuple[SpaceMap, FakeModel]:
    """A map whose passes align only when they hold at most this many cameras."""
    model = FakeModel()
    m = SpaceMap(model, clock=lambda: 0.0)  # type: ignore[arg-type]
    m._choose_anchors = lambda images: []  # type: ignore[method-assign]
    m._align = lambda solved, anchors: (  # type: ignore[method-assign]
        Similarity.identity(),
        0.01 if model.passes[-1] <= aligns_with_cameras else 0.5,
    )
    m._place = lambda device, view, anchors, aligned: Placement(view, None) if aligned else None  # type: ignore[method-assign]
    m._maybe_refresh = lambda placed: False  # type: ignore[method-assign]
    m._maybe_extend = lambda placed, anchors, solved, fit: False  # type: ignore[method-assign]
    return m, model


def cameras(*names: str) -> list[CameraImage]:
    return [CameraImage(n, Image.new("RGB", (320, 240))) for n in names]


def test_cameras_that_confuse_each_other_are_solved_apart():
    m, model = mapper(aligns_with_cameras=1)
    result = m._solve_batch(cameras("fixed", "phone"))
    assert model.passes == [2, 1, 1]
    assert result.aligned and set(result.placed) == {"fixed", "phone"}


def test_a_joint_pass_that_aligns_is_kept():
    m, model = mapper(aligns_with_cameras=2)
    result = m._solve_batch(cameras("fixed", "phone"))
    assert model.passes == [2]
    assert set(result.placed) == {"fixed", "phone"}


def test_a_lone_camera_that_fails_is_not_retried():
    m, model = mapper(aligns_with_cameras=0)
    result = m._solve_batch(cameras("phone"))
    assert model.passes == [1]
    assert not result.aligned and not result.placed


def textured_view(seed: int, x: float = 0.0) -> View:
    image = np.random.default_rng(seed).integers(0, 255, (240, 320, 3), dtype=np.uint8)
    pose = np.eye(4)
    pose[0, 3] = x
    return View(image, np.full((240, 320), 2.0), np.ones((240, 320)), K, pose)


@pytest.fixture
def always_matched(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(mapper_module, "match_evidence", lambda a, b: MatchEvidence(200, 200, 0.8, 0.5))


@pytest.mark.usefixtures("always_matched")
def test_fixed_camera_holds_its_pose_when_the_network_jumps():
    m = SpaceMap(FakeModel(), clock=lambda: 0.0)  # type: ignore[arg-type]
    m.placements["fixed"] = Placement(textured_view(1), None)
    anchor = Keyframe("fixed", textured_view(1), 0.0)
    placed = m._place("fixed", textured_view(1, x=1.0), [anchor], True)  # same picture, pose half the depth away
    assert placed is not None and not placed.moving
    assert abs(placed.view.c2w[0, 3]) < 0.15  # only eased toward the jump


@pytest.mark.usefixtures("always_matched")
def test_a_new_picture_follows_the_network():
    m = SpaceMap(FakeModel(), clock=lambda: 0.0)  # type: ignore[arg-type]
    m.placements["phone"] = Placement(textured_view(1), None)
    anchor = Keyframe("phone", textured_view(1), 0.0)
    placed = m._place("phone", textured_view(2, x=1.0), [anchor], True)
    assert placed is not None and placed.moving
    assert placed.view.c2w[0, 3] == pytest.approx(1.0)


def turned(angle: float, position: tuple[float, float, float]) -> np.ndarray:
    c, s = np.cos(angle), np.sin(angle)
    pose = np.eye(4)
    pose[:3, :3] = [[c, 0, s], [0, 1, 0], [-s, 0, c]]
    pose[:3, 3] = position
    return pose


def test_a_piece_mapped_while_lost_joins_where_it_belongs():
    """The same image placed in a piece and in the main map tells where the piece
    goes: its keyframes move by that shift, turn and scale."""
    main = SpaceMap(FakeModel(), clock=lambda: 0.0)  # type: ignore[arg-type]
    piece = SpaceMap(FakeModel(), clock=lambda: 0.0, pieces=False)  # type: ignore[arg-type]
    # In the piece, the shared image is at the origin and another keyframe 1 unit along x.
    shared = textured_view(1)
    other = textured_view(2, x=1.0)
    piece.keyframes = [Keyframe("m", shared, 0.0, 0), Keyframe("m", other, 0.0, 1)]
    # In the main map the same image sits turned by 90 degrees at (3, 0, 4), with
    # depths twice as large: the piece is in half-size units.
    here = View(shared.image, shared.depth * 2, shared.conf, K, turned(np.pi / 2, (3.0, 0.0, 4.0)))
    assert main._join(piece, shared, here)
    moved = main.keyframes[1].view
    assert np.allclose(moved.c2w[:3, 3], [3.0, 0.0, 2.0])  # 1 unit of x -> 2 m, turned onto -z
    assert np.allclose(moved.depth, 4.0)
    assert len(main._ties) == 1  # the piece's keyframes stay tied together


def test_a_piece_without_shared_surface_is_not_joined():
    main = SpaceMap(FakeModel(), clock=lambda: 0.0)  # type: ignore[arg-type]
    piece = SpaceMap(FakeModel(), clock=lambda: 0.0, pieces=False)  # type: ignore[arg-type]
    view = textured_view(1)
    piece.keyframes = [Keyframe("m", view, 0.0, 0)]
    blank = View(view.image, np.zeros((240, 320)), view.conf, K, np.eye(4))
    assert not main._join(piece, view, blank)
    assert not main.keyframes
