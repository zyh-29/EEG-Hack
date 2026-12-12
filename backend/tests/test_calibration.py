import cv2
import numpy as np
import pytest

from app.services.space.calibration import (
    GRID, GRID_DICT, LENS, aruco, fit_lens, grid_points, lens_points, resize_k, solve_pose, stable_pose,
)

K = np.array([[1250., 0, 959.5], [0, 1250., 539.5], [0, 0, 1]])
D = np.zeros(5)


def test_resize_and_rotated_crop_rejection():
    small = resize_k(K, (1920, 1080), (640, 360))
    assert np.allclose(small[0], [1250/3, 0, 319.5])
    assert np.allclose(resize_k(small, (640, 360), (1920, 1080)), K)
    assert resize_k(K, (1920, 1080), (504, 280), network=True)[1, 2] == 140
    for size in [(1080, 1920), (640, 480)]:
        with pytest.raises(ValueError):
            resize_k(K, (1920, 1080), size)


def test_missing_and_wrong_board():
    img = LENS.generateImage((960, 600))
    assert len(lens_points(img)[0]) == 28
    for frame in (img, np.zeros_like(img)):
        with pytest.raises(ValueError):
            grid_points(frame)
    with pytest.raises(ValueError):
        lens_points(np.zeros_like(img))


def test_varied_lens_and_degenerate_samples():
    obj = LENS.getChessboardCorners()
    samples = []
    for i in range(16):
        r = np.array([.25*(-1)**i, .33*(-1)**(i//2), .1*i])
        t = np.array([-.18 + (i%4-1.5)*.18, -.17+(i//4)*.07, .61+.05*(i%3)])
        uv = cv2.projectPoints(obj, r, t, K, D)[0].reshape(-1, 2)
        samples.append((obj, uv))
    assert np.allclose(fit_lens(samples, (1920, 1080))["k"], K, atol=.01)
    for invalid in [samples[:4], [samples[0]]*14]:
        with pytest.raises(ValueError):
            fit_lens(invalid, (1920, 1080))


def render_grid(r, t):
    image = np.full((1080, 1920), 255, np.uint8)
    for i, xyz in enumerate(GRID.getObjPoints()):
        uv = cv2.projectPoints(xyz, r, t, K, D)[0].reshape(-1, 2)
        marker = aruco.generateImageMarker(GRID_DICT, i, 280)
        transform = cv2.getPerspectiveTransform(np.float32([[0, 0], [279, 0], [279, 279], [0, 279]]), uv)
        image = np.minimum(image, cv2.warpPerspective(marker, transform, (1920, 1080), borderValue=255))
    return image


@pytest.mark.parametrize("height", [0., .74])
def test_rendered_three_camera_board_and_inverse(height):
    for tilt in (-.55, .37, .72):
        r, t = np.array([tilt, -.36, .18]), np.array([-.2, -.11, 1.35])
        gray = render_grid(r, t)
        pose, error = solve_pose(*grid_points(gray), K, D, height)
        expected = -cv2.Rodrigues(r)[0].T @ t
        assert np.linalg.norm(pose[:3, 3] - [expected[0], height-expected[2], expected[1]]) < .035
        assert error < 1.5
        saved = stable_pose([(pose, error)]*3, height)
        assert np.allclose(pose @ saved["w2c"], np.eye(4))
        assert np.isclose(np.linalg.det(pose[:3, :3]), 1)
        moved = pose.copy()
        moved[0, 3] += .15
        with pytest.raises(ValueError, match="moved"):
            stable_pose([(pose, error)]*2 + [(moved, error)], height)


def test_planar_tie_rejected(monkeypatch):
    r = np.array([.1, 0., 0.])
    t = np.array([-.2, -.12, 4.])
    xyz = np.concatenate(GRID.getObjPoints()).astype(float)
    uv = np.mean([cv2.projectPoints(xyz, rv, t, K, D)[0] for rv in [r, -r]], axis=0).reshape(-1, 2)
    monkeypatch.setattr(cv2, "solvePnPGeneric", lambda *a, **kw: (2, [r, -r], [t[:, None]]*2, None))
    monkeypatch.setattr(cv2, "solvePnPRefineLM", lambda *args: args[-2:])
    with pytest.raises(ValueError, match="Ambiguous"):
        solve_pose(xyz, uv, K, D, 0)
