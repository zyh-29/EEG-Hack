import numpy as np
import cv2
import pytest
from PIL import Image
from app.services.space.mapper import CameraImage
from app.services.space.fixed_map import FixedMap
from app.services.space.geometry_model import View
from app.services.space.landmarks import References
from tests.test_fixed_map import scene, PlaneDepth
from tests.test_calibration import K, render_grid


def tabletop(mode="visible", light=1):
    rng = np.random.default_rng(43)
    texture = rng.integers(0, 240, (180, 240), dtype=np.uint8)
    texture = cv2.resize(texture, (2400, 1800), interpolation=cv2.INTER_CUBIC)
    if mode != "removed":
        texture[610:950, 850:1340] = 255
    images = []
    for d, tilt in zip("abc", [-0.55, 0.37, 0.72]):
        r, t = np.array([tilt, -0.36, 0.18]), np.array([-0.2, -0.11, 1.35])
        h = (
            K
            @ np.column_stack([cv2.Rodrigues(r)[0][:, :2], t])
            @ np.array([[0.001, 0, -0.9], [0, 0.001, -0.65], [0, 0, 1.0]])
        )
        frame = cv2.warpPerspective(texture, h, (1920, 1080), borderValue=128)
        if mode != "removed":
            frame = np.minimum(frame, render_grid(r, t))
        if mode == "partial":
            frame[310:740, 750:1080] = 127
        images.append(
            CameraImage(d, Image.fromarray(np.uint8(frame * light)).convert("RGB"))
        )
    return images


def test_board_removal_and_scale(client):
    repo = client.app.state.container.repos.calibrations
    _, profiles = scene()
    mapping = FixedMap(PlaneDepth(profiles), profiles)
    refs = mapping.references = References(profiles, repo, "alpha", "desk")
    visible = tabletop()
    for _ in range(2):
        mapping.update(visible)
    assert refs.rows, refs.status
    assert not repo.references("other", "desk") and not repo.references("alpha", "room")
    restored = References(profiles, repo, "alpha", "desk")
    restored.load()
    assert restored.rows == refs.rows
    mapping.references = restored
    mapping.model.factor = 2.8
    for mode, light in [
        ("partial", 1),
        ("removed", 1),
        ("removed", 0.82),
        ("visible", 1),
    ]:
        result = mapping.update(tabletop(mode, light))
        print(
            mode, [(d, round(m["depth_scale"], 4)) for d, m in mapping.metrics.items()]
        )
        assert len(result.placed) == 3
        assert all(
            abs(m["depth_scale"] / 2.8 - 1) < 0.05 for m in mapping.metrics.values()
        )
        if mode == "removed":
            assert set(mapping.sources.values()) == {"landmarks"}
    profiles["a"]["version"] = "replacement"
    changed = References(profiles, repo, "alpha", "desk")
    changed.load()
    assert not changed.rows


def test_movement_recovery():
    rng = np.random.default_rng(32)
    points = rng.uniform([-0.8, -0.5, 1.65], [0.8, 0.5, 2.65], (100, 3))
    desc = rng.integers(0, 120, (100, 128)).astype(np.float32)
    k = np.array([[300.0, 0, 160], [0, 300.0, 120], [0, 0, 1.0]])

    def observe(x, rot=0.0):
        pose = np.eye(4)
        pose[0, 3] = x
        pose[:3, :3] = cv2.Rodrigues(np.array([0.0, rot, 0.0]))[0]
        q = (points - pose[:3, 3]) @ pose[:3, :3] @ k.T
        uv = q[:, :2] / q[:, 2:]
        z = np.ones((240, 320))
        v = View(np.zeros((240, 320, 3), np.uint8), z, z.copy(), k, np.eye(4))
        v._cache["sift"] = (uv - 0.5, desc)
        for (u, w), depth in zip(uv.astype(int), q[:, 2]):
            if 0 <= w < 240 and 0 <= u < 320:
                z[w, u] = depth / 2
        v._solid = np.ones_like(z, bool)
        return v

    refs = References(
        {d: dict(version="x", pose=dict(c2w=np.eye(4).tolist())) for d in "abc"}
    )
    refs.rows["a"] = list(zip(points.tolist(), desc.tolist()))
    mask = np.zeros((240, 320))
    mask[:, :90] = 1
    refs.check("a", observe(0), mask)
    assert refs.status["a"]["state"] == "Stable"
    # A small shift is noise: the calibrated pose stays, nothing is rejected.
    for _ in range(4):
        pose, _, _, _ = refs.check("a", observe(0.13, 0.06), mask)
        assert pose[0, 3] == 0 and refs.status["a"]["state"] == "Stable"
    # A big one, seen three rounds in a row, is a moved camera.
    for n in (1, 2):
        with pytest.raises(ValueError, match="movement|invalid"):
            refs.check("a", observe(0.3, 0.12), mask)
        assert refs.poses["a"][0, 3] == 0
    pose, scale, _, _ = refs.check("a", observe(0.3, 0.12), mask)
    assert np.isclose(pose[0, 3], 0.3, atol=0.002) and abs(scale - 2) < 0.01
    assert refs.initial["a"][0, 3] == refs.poses["b"][0, 3] == 0
    for _ in range(4):
        with pytest.raises(ValueError):
            refs.check("a", observe(0), np.ones_like(mask))
    assert refs.status["a"]["state"] == "Recalibration required"
