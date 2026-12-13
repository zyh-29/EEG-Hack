"""Once calibrated, a fixed camera keeps its pose: small shifts are noted, only a big
shift that holds for three rounds in a row counts as a moved camera."""
from copy import deepcopy
from io import BytesIO

import cv2
import numpy as np
import pytest
from PIL import Image

from app.services.space.calibration import SHIFT_DEG, SHIFT_M, SHIFT_ROUNDS, drift, moved, shifted
from app.services.space.fixed_map import FixedMap
from app.services.space.geometry_model import View
from app.services.space.landmarks import References
from app.services.space.mapper import CameraImage
from tests.test_fixed_map import PlaneDepth, scene


def pose(x=0., y=0., deg=0.):
    p = np.eye(4)
    p[:3, :3] = cv2.Rodrigues(np.array([0., np.radians(deg), 0.]))[0]
    p[:3, 3] = x, y, 0
    return p


def test_shifted_thresholds():
    still = pose()
    assert not shifted(still, pose(x=SHIFT_M - .01)) and shifted(still, pose(x=SHIFT_M + .01))
    assert not shifted(still, pose(deg=SHIFT_DEG - .5)) and shifted(still, pose(deg=SHIFT_DEG + .5))
    # Between the calibration tolerance (8 cm / 2 degrees) and a shift: moved, not shifted.
    assert moved(still, pose(x=.1)) and not shifted(still, pose(x=.1))
    assert moved(still, pose(deg=4)) and not shifted(still, pose(deg=4))
    assert SHIFT_ROUNDS == 3
    assert drift(still, pose(x=.01)) is None
    assert drift(still, pose(x=.1)) == "slightly moved, calibration kept"
    assert drift(still, pose(x=.3), 2) == "looks moved (2/3), calibration kept"


class Rig:
    """Three rendered board views. The cameras really sit where `truth` says;
    `profiles` is the calibration the map was given, which tests nudge."""

    def __init__(self):
        self.live, self.profiles = scene()
        self.truth = deepcopy(self.profiles)
        self.map = FixedMap(PlaneDepth(self.truth), self.profiles)

    def nudge(self, d, dx=0., dy=0.):
        c2w = np.array(self.truth[d]["pose"]["c2w"])
        c2w[0, 3] += dx
        c2w[1, 3] += dy
        self.profiles[d]["pose"]["c2w"] = c2w.tolist()

    def images(self, blank=()):
        out = []
        for c in self.live:
            im = Image.open(BytesIO(c.image.data))
            out.append(CameraImage(c.device_id, Image.new("RGB", im.size, "white") if c.device_id in blank else im))
        return out

    def update(self, blank=()):
        return self.map.update(self.images(blank))


def test_small_shift_keeps_pose_and_true_scale():
    rig = Rig()
    rig.nudge("a", dy=.12)  # 12 cm off in height: over 8 cm, under 20 cm
    for _ in range(SHIFT_ROUNDS + 1):
        result = rig.update()
        assert len(result.placed) == 3
        assert rig.map.shifts["a"] == 0
    # Placed where it was calibrated...
    calibrated = np.array(rig.profiles["a"]["pose"]["c2w"])
    assert np.allclose(result.placed["a"].view.c2w[:3, 3], calibrated[:3, 3])
    # ...with depth scale from the board seen this round, not biased by the old pose.
    assert all(abs(m["depth_scale"] - 2) < .01 for m in rig.map.metrics.values())
    assert rig.map.notes == {"a": "slightly moved, calibration kept"}


def test_shift_counter_resets_on_a_normal_round():
    rig = Rig()
    for n in (1, 2):
        rig.nudge("a", dx=.4)
        rig.update()  # accepted: one big shift is not yet a moved camera
        assert rig.map.shifts["a"] == n
        assert rig.map.notes["a"] == f"looks moved ({n}/3), calibration kept"
    rig.nudge("a")  # back where it was calibrated
    rig.update()
    assert rig.map.shifts["a"] == 0 and "a" not in rig.map.notes
    rig.nudge("a", dx=.4)
    rig.update()
    rig.update()
    with pytest.raises(ValueError, match="moved"):
        rig.update()
    with pytest.raises(ValueError, match="moved"):  # stays moved while it is moved
        rig.update()
    rig.nudge("a")
    assert len(rig.update().placed) == 3


def test_round_without_board_holds_the_count():
    rig = Rig()
    rig.nudge("a", dx=.4)
    rig.update()
    rig.update()
    for _ in range(2):  # board hidden: the round fails, the count neither grows nor clears
        with pytest.raises(ValueError, match="not detected"):
            rig.update(blank={"a"})
        assert rig.map.shifts["a"] == 2
    with pytest.raises(ValueError, match="moved"):
        rig.update()


def test_new_map_starts_counting_again():
    rig = Rig()
    rig.nudge("a", dx=.4)
    rig.update()
    rig.update()
    # switch_mode / recalibration builds a new FixedMap with the new profiles.
    rig.map = FixedMap(PlaneDepth(rig.truth), rig.profiles)
    rig.update()
    assert rig.map.shifts["a"] == 1


def landmark_rig():
    rng = np.random.default_rng(32)
    points = rng.uniform([-0.8, -0.5, 1.65], [0.8, 0.5, 2.65], (100, 3))
    desc = rng.integers(0, 120, (100, 128)).astype(np.float32)
    k = np.array([[300.0, 0, 160], [0, 300.0, 120], [0, 0, 1.0]])

    def observe(x, rot=0.0):
        p = np.eye(4)
        p[0, 3] = x
        p[:3, :3] = cv2.Rodrigues(np.array([0.0, rot, 0.0]))[0]
        q = (points - p[:3, 3]) @ p[:3, :3] @ k.T
        uv = q[:, :2] / q[:, 2:]
        z = np.ones((240, 320))
        v = View(np.zeros((240, 320, 3), np.uint8), z, z.copy(), k, np.eye(4))
        v._cache["sift"] = (uv - 0.5, desc)
        for (u, w), depth in zip(uv.astype(int), q[:, 2]):
            if 0 <= w < 240 and 0 <= u < 320:
                z[w, u] = depth / 2
        v._solid = np.ones_like(z, bool)
        return v

    refs = References({d: dict(version="x", pose=dict(c2w=np.eye(4).tolist())) for d in "abc"})
    refs.rows["a"] = list(zip(points.tolist(), desc.tolist()))
    mask = np.zeros((240, 320))
    mask[:, :90] = 1
    return refs, observe, mask


def test_landmarks_small_shift_is_stable():
    refs, observe, mask = landmark_rig()
    refs.check("a", observe(0), mask)
    assert refs.status["a"]["state"] == "Stable" and "reason" not in refs.status["a"]
    for _ in range(SHIFT_ROUNDS + 2):
        p, scale, _, _ = refs.check("a", observe(0.12, np.radians(4)), mask)
        assert p[0, 3] == 0 and abs(scale - 2) < .01
        assert refs.status["a"]["state"] == "Stable"
        assert refs.status["a"]["reason"] == "slightly moved, calibration kept"
        assert not refs.moves
    refs.check("a", observe(0), mask)
    assert "reason" not in refs.status["a"]


def test_landmarks_big_shift_three_rounds_adopts_pose():
    refs, observe, mask = landmark_rig()
    refs.check("a", observe(0), mask)
    for state in ("Suspected movement", "Calibration invalid"):
        with pytest.raises(ValueError, match=state):
            refs.check("a", observe(0.3), mask)
        assert refs.poses["a"][0, 3] == 0
    p, _, _, _ = refs.check("a", observe(0.3), mask)
    assert np.isclose(p[0, 3], 0.3, atol=0.002)
    assert refs.status["a"]["state"] == "Stable · recovered (session only)"
    assert refs.initial["a"][0, 3] == 0


def test_landmarks_back_in_place_clears_suspicion():
    refs, observe, mask = landmark_rig()
    refs.check("a", observe(0), mask)
    for _ in range(2):
        with pytest.raises(ValueError):
            refs.check("a", observe(0.3), mask)
    refs.check("a", observe(0.02), mask)  # back: stable, suspicion forgotten
    assert refs.status["a"]["state"] == "Stable" and not refs.moves
    with pytest.raises(ValueError, match="Suspected movement"):
        refs.check("a", observe(0.3), mask)


def test_service_shows_slight_move_without_pausing():
    import asyncio
    from types import SimpleNamespace

    from app.core.config import Settings
    from app.services.space.space_service import SpaceService
    from app.services.vision_service import MockVisionService

    rig = Rig()
    rig.nudge("a", dx=.1)
    service = SpaceService(Settings(), SimpleNamespace(rig_images=lambda uid, env: rig.live),
                           MockVisionService(), PlaneDepth(rig.truth))
    service.switch_mode("user", "demo", rig.profiles)
    s = service._session("user")

    async def nothing(*args):
        return []
    service._detect = nothing
    asyncio.run(service._round("user", s))
    assert s.status == "live", s.message
    shown = {c.device_id: c.calibration for c in s.cameras}
    assert shown == {"a": "board verified · slightly moved, calibration kept",
                     "b": "board verified", "c": "board verified"}
