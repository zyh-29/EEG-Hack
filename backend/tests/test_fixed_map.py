"""Analytic metric plane with three independently rendered board views."""
import asyncio
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from app.core.config import Settings
from app.services.space.calibration import resize_k, stable_pose
from app.services.space.fixed_map import FixedMap, rectify
from app.services.space.geometry_model import View
from app.services.space.mapper import SpaceMap
from app.services.space.rig import config
from app.services.space.space_service import SpaceService
from app.services.vision_service import MockVisionService
from tests.test_calibration import K, render_grid
from tests.test_rig import camera


def scene(height=.74):
    live, profiles = [], {}
    for d, tilt in zip("abc", [-.55, .37, .72]):
        r, t = np.array([tilt, -.36, .18]), np.array([-.2, -.11, 1.35])
        img = render_grid(r, t)
        c = camera(d, img)
        live.append(c)
        w = np.array([[1., 0, 0, 0], [0, 0, -1, height], [0, 1, 0, 0], [0, 0, 0, 1]])
        b = np.eye(4)
        b[:3, :3], b[:3, 3] = cv2.Rodrigues(r)[0], t
        pose = w @ np.linalg.inv(b)
        profiles[d] = dict(config=config(c), version="shared",
                           lens=dict(k=K.tolist(), distortion=[0.]*5, resolution=[1920, 1080]),
                           pose=stable_pose([(pose, 0.)]*3, height))
    return live, profiles


class PlaneDepth:
    status = "ready"
    factor = 2.

    def __init__(self, profiles):
        self.profiles = profiles

    def infer(self, images):
        views = []
        for im, p in zip(images, self.profiles.values(), strict=True):
            pose = np.array(p["pose"]["c2w"])
            view = View.of_image(im)
            h, w = view.depth.shape
            k = resize_k(K, im.size, (w, h), network=True)
            y, x = np.mgrid[:h, :w]
            rays = np.stack([x+.5, y+.5, np.ones_like(y)], -1) @ np.linalg.inv(k).T
            view.depth = (pose[1, 3] - p["pose"]["height"]) / np.maximum(.1, -(rays @ pose[1, :3])) / self.factor
            view.conf.fill(1)
            # Deliberately wrong model poses and intrinsics must be ignored.
            views.append(view)
        return views


def test_fixed_service_no_slam_no_stale_scale(monkeypatch):
    live, profiles = scene()
    model = PlaneDepth(profiles)
    watch = SimpleNamespace(rig_images=lambda uid, env: live)
    service = SpaceService(Settings(), watch, MockVisionService(), model)
    service.switch_mode("user", "demo", profiles)
    s = service._session("user")
    monkeypatch.setattr(SpaceMap, "update", lambda *args: pytest.fail("SLAM ran"))
    async def empty(*args):
        return []
    service._detect = empty
    asyncio.run(service._round("user", s))
    assert s.status == "live", s.message
    assert isinstance(s.map, FixedMap) and s.map_bytes and s.frame.scale == 1
    assert len(s.cameras) == 3 and all(c.placed and c.triangles > 0 for c in s.cameras)
    assert np.allclose(s.map.surface().vertices[:, 1], .74, atol=.01)
    for c in s.cameras:
        assert np.isclose(c.depth_scale, 2.)
        assert np.allclose(c.position, np.array(profiles[c.device_id]["pose"]["c2w"])[:3, 3], atol=.0001)
    from dataclasses import replace
    model.factor = 3.
    live[:] = [replace(c, seq=2) for c in live]
    asyncio.run(service._round("user", s))
    assert all(np.isclose(c.depth_scale, 3.) and np.isclose(c.scale_change, .5) for c in s.cameras)
    live[:] = [replace(c, seq=3) for c in live]
    live[0] = camera("a", np.full((1080, 1920), 255, np.uint8), 3)
    asyncio.run(service._round("user", s))
    assert not s.cameras and "not detected" in s.message
    assert s.map_version == 2
    service.switch_mode("user")
    assert type(service._session("user").map) is SpaceMap
    assert not service.surface("user")[1]


def test_moved_camera_and_invalid_config():
    from app.services.space.mapper import CameraImage
    from PIL import Image
    from io import BytesIO
    live, profiles = scene()
    profiles["a"]["pose"]["c2w"][0][3] += .2
    mapping = FixedMap(PlaneDepth(profiles), profiles)
    with pytest.raises(ValueError, match="moved"):
        mapping.update([CameraImage(c.device_id, Image.open(BytesIO(c.image.data))) for c in live])
    with pytest.raises(ValueError):
        rectify(live, profiles, "other")
