"""Outlines give things their true angle, size, color and picture."""

import asyncio
from types import SimpleNamespace

import numpy as np
import pytest

from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject
from app.services.space import look
from app.services.space.geometry import project
from app.services.space.geometry_model import View
from app.services.space.layout import Layout, arrange
from app.services.space.objects import Tracker, lift
from tests.test_space_layout import track

H, W = 360, 480
K = np.array([[420.0, 0, W / 2], [0, 420.0, H / 2], [0, 0, 1]])
TABLE = 0.75


def looking_down(at=(0.0, TABLE, 0.0), eye=(0.1, 1.45, 0.75)) -> View:
    """A camera above a level tabletop, with perfect depth."""
    eye, at = np.array(eye), np.array(at)
    forward = (at - eye) / np.linalg.norm(at - eye)
    right = np.cross(forward, [0, 1, 0])
    right /= np.linalg.norm(right)
    c2w = np.eye(4)
    c2w[:3, :3] = np.stack([right, np.cross(forward, right), forward], 1)
    c2w[:3, 3] = eye
    v, u = np.mgrid[0:H, 0:W] + 0.5
    rays = np.stack([(u - K[0, 2]) / K[0, 0], (v - K[1, 2]) / K[1, 1], np.ones((H, W))], -1) @ c2w[:3, :3].T
    depth = (TABLE - eye[1]) / np.minimum(rays[..., 1], -1e-3)
    return View(np.zeros((H, W, 3), np.uint8), depth, np.ones((H, W)), K, c2w)


def lying(view: View, name: str, place, size, yaw: float) -> tuple[DetectedObject, np.ndarray]:
    """What the camera sees of a flat rectangle: a red front half, a blue back half."""
    import cv2

    right, front = np.array([np.cos(yaw), 0, -np.sin(yaw)]) * size[0] / 2, np.array([np.sin(yaw), 0, np.cos(yaw)]) * size[1] / 2
    middle, picture = np.array([place[0], TABLE, place[1]]), np.full((H, W, 3), 200, np.uint8)
    mask = np.zeros((H, W), np.uint8)
    for near, color in ((0, (20, 40, 200)), (1, (200, 30, 20))):
        corners = [middle + a * right + b * front for a, b in ((-1, near - 1), (1, near - 1), (1, near), (-1, near))]
        u, v, _ = project(np.array(corners), view.k, view.c2w)
        shape = np.stack([u, v], -1).round().astype(np.int32)
        cv2.fillConvexPoly(picture, shape, color)
        cv2.fillConvexPoly(mask, shape, 1)
    rows, cols = np.flatnonzero(mask.any(1)), np.flatnonzero(mask.any(0))
    box = BoundingBox(x=cols[0] / W, y=rows[0] / H, width=np.ptp(cols) / W, height=np.ptp(rows) / H)
    return DetectedObject(name=name, confidence=0.8, bounding_box=box, mask=mask > 0), picture


@pytest.mark.parametrize("yaw", [0.0, 0.5, -0.7])
def test_a_keyboard_lies_at_its_true_angle_and_size(yaw):
    view = looking_down()
    det, _ = lying(view, "keyboard", (0.05, -0.05), (0.44, 0.13), yaw)
    s = lift(det, view, "a")
    assert np.allclose(s.size[[0, 2]], [0.44, 0.13], atol=0.02)
    assert np.allclose(s.position[[0, 2]], [0.05, -0.05], atol=0.015)
    assert abs((s.yaw - yaw + np.pi / 2) % np.pi - np.pi / 2) < np.radians(3)


def test_its_picture_is_straight_and_the_right_way_round():
    view = looking_down()
    det, picture = lying(view, "book", (0.0, 0.0), (0.18, 0.26), 0.4)
    s = lift(det, view, "a")
    paint = look.paint_top(picture, det.mask, view, s.position, s.size, s.yaw, None)
    h = paint.image.shape[0]
    assert paint.image.shape[0] > paint.image.shape[1]
    back, front = paint.image[: h // 2 - 4].mean((0, 1)), paint.image[h // 2 + 4 :].mean((0, 1))
    assert back[2] > 150 > back[0] and front[0] > 150 > front[2]  # blue behind, red in front


def test_main_color_ignores_print_and_background():
    picture = np.full((80, 80, 3), 255, np.uint8)
    mask = np.zeros((80, 80), bool)
    mask[10:70, 10:70] = True
    picture[10:70, 10:70] = (30, 90, 180)
    picture[30:40, 10:70] = (240, 240, 240)  # a white stripe
    assert np.allclose(look.main_color(picture, mask), (30, 90, 180), atol=4)
    assert look.hex_color(np.array([30.0, 90.0, 180.0])) == "#1e5ab4"


def test_the_best_picture_stays_and_follows_the_thing():
    t, view = Tracker(), looking_down()
    det, picture = lying(view, "book", (0.0, 0.0), (0.18, 0.26), 0.4)
    for i, score in enumerate((900.0, 950.0, 3000.0)):
        s = lift(det, view, "a")
        s.paint = look.Paint(np.full((4, 4, 3), i, np.uint8), "top", score)
        s.color = np.array([10.0, 20.0, 30.0])
        t.update([s], [view], float(i))
    assert t.tracks[0].paint.image[0, 0, 0] == 2 and t.tracks[0].paint_version == 2
    assert np.allclose(t.tracks[0].color, [10, 20, 30])


def test_no_picture_of_documents_or_where_a_person_is():
    from app.services.space.space_service import _add_looks
    from PIL import Image

    view = looking_down()
    det, picture = lying(view, "book", (0.0, 0.0), (0.18, 0.26), 0.0)
    card, _ = lying(view, "id card", (0.0, 0.0), (0.18, 0.26), 0.0)
    hand = DetectedObject(name="person", confidence=0.5, bounding_box=det.bounding_box.model_copy())
    for found, expected in (([det], True), ([det, hand], False), ([card], False)):
        s = lift(found[0], view, "a")
        _add_looks(Image.fromarray(picture), found, [(s, found[0].bounding_box, view)])
        assert (s.paint is not None) == expected and s.color is not None


def test_cabinet_beside_the_desk_and_keyboard_fully_on_it():
    desk = track(1, "table", "furniture", [0, 0, 0], [1.4, 0.75, 0.7])
    cabinet = track(2, "cabinet", "furniture", [0.85, 0, 0.05], [0.5, 0.8, 0.5])
    keyboard = track(3, "keyboard", "item", [0.2, 0.75, -0.33], [0.42, 0.03, 0.14])
    monitor = track(4, "monitor", "furniture", [-0.3, 0.74, -0.36], [0.55, 0.4, 0.18])
    by_id = {t.id: t for t in arrange([desk, cabinet, keyboard, monitor], Layout())[0]}
    assert abs(by_id[2].position[0] - (0.7 + 0.25)) < 1e-6  # flush with the desk's side
    assert by_id[3].position[2] >= -0.35 + 0.07 - 1e-6 and by_id[3].position[1] == 0.75
    assert by_id[4].position[2] >= -0.35 + 0.09 - 1e-6 and by_id[4].position[1] == 0.75


def test_the_view_works_without_the_outline_model(tmp_path):
    from app.services.space.outlines import Outliner
    from app.services.space.space_service import Session, SpaceService

    broken = Outliner(tmp_path)
    broken.status = "error"
    assert broken.outline(None, []) == []
    service = SpaceService(None, None, None, None, outliner=None)  # type: ignore[arg-type]
    service.vision = SimpleNamespace(
        detect_objects=lambda data: asyncio.sleep(0, result=["x"]),
        detect_window=lambda data, window: asyncio.sleep(0, result=[]),
    )
    service._sessions["u"] = Session(None)  # type: ignore[arg-type]
    camera = SimpleNamespace(device_id="p", image=SimpleNamespace(data=b"", width=640, height=480))
    assert asyncio.run(service._detect("u", camera)) == ["x"]


def test_outlines_wait_while_a_phone_walks_or_is_lost(monkeypatch):
    from app.schemas.space import SpaceCamera
    from app.services.space import space_service as module

    now = [100.0]
    monkeypatch.setattr(module, "time", SimpleNamespace(monotonic=lambda: now[0]))
    service = module.SpaceService(None, None, None, None)  # type: ignore[arg-type]
    s = service._sessions["u"] = module.Session(None)  # type: ignore[arg-type]
    phone = SimpleNamespace(device_id="p")
    assert service._time_to_outline("u", phone)
    s.cameras = [SpaceCamera(device_id="p", placed=True, moving=True)]
    assert not service._time_to_outline("u", phone)
    now[0] += 3
    assert service._time_to_outline("u", phone)
    s.cameras = [SpaceCamera(device_id="p", placed=False)]
    now[0] += 60
    assert not service._time_to_outline("u", phone)
    s.cameras = [SpaceCamera(device_id="p", placed=True)]  # standing still: every time
    assert service._time_to_outline("u", phone) and service._time_to_outline("u", phone)
