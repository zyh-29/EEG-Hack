"""OpenCV pinhole calibration. All lengths are metres, all errors RMS pixels."""
from datetime import UTC, datetime

import cv2
import numpy as np

from app.services.space.geometry import rotation_angle

aruco = cv2.aruco
GRID_DICT = aruco.getPredefinedDictionary(aruco.DICT_5X5_100)
LENS_DICT = aruco.getPredefinedDictionary(aruco.DICT_4X4_50)
GRID = aruco.GridBoard((3, 2), 0.120, 0.014, GRID_DICT)
LENS = aruco.CharucoBoard((8, 5), 0.046, 0.034, LENS_DICT)
BOARD = dict(dictionary="DICT_5X5_100", columns=3, rows=2, side=0.120, gap=0.014)
MIN_VIEWS = 12
POSE_VIEWS = 3


def resize_k(k, original, size, *, network=False):
    """Full-frame resize only. OpenCV centres at 0, mapper centres at 0.5."""
    sx, sy = np.asarray(size) / np.asarray(original)
    if not network and abs(sx / sy - 1) > .003:
        raise ValueError("Orientation or crop changed. Recalibrate the lens.")
    out = np.asarray(k, dtype=float).copy()
    out[:2, 2] += .5
    out[:2] *= np.array([sx, sy])[:, None]
    if not network:
        out[:2, 2] -= .5
    return out


def lens_points(gray):
    corners, ids, _, _ = aruco.CharucoDetector(LENS).detectBoard(gray)
    if ids is None or len(ids) < 14:
        raise ValueError("Show at least 14 ChArUco corners, closer and in focus.")
    uv = corners.reshape(-1, 2)
    if cv2.contourArea(cv2.convexHull(uv)) < .035 * gray.size:
        raise ValueError("Bring the ChArUco board closer.")
    return LENS.getChessboardCorners()[ids.ravel()], uv


def signature(xyz, uv, size):
    h, _ = cv2.findHomography(xyz[:, :2], uv)
    if h is None:
        raise ValueError("Degenerate view. Tilt the board.")
    quad = np.float32([[0, 0], [.368, 0], [.368, .23], [0, .23]])
    return cv2.perspectiveTransform(quad[None], h)[0] / size


def fit_lens(samples, size):
    if len(samples) < MIN_VIEWS:
        raise ValueError("Collect 12 distinct ChArUco views.")
    obj, pixels = zip(*samples)
    extent = np.ptp(np.concatenate(pixels), axis=0) / size
    if min(extent) < .65:
        raise ValueError("Cover more of the image, including the edges.")
    rms, k, dist, rotations, translations, std, _, errors = cv2.calibrateCameraExtended(
        list(obj), list(pixels), tuple(size), None, None, flags=cv2.CALIB_FIX_K3)
    normals = np.array([cv2.Rodrigues(r)[0][:, 2] for r in rotations])
    if min(np.ptp(normals[:, :2], axis=0)) < .32 or np.std([t[2, 0] for t in translations]) < .035:
        raise ValueError("Vary distance and tilt left, right, up and down.")
    if (not np.isfinite(rms) or rms > 1.0 or errors.max() > 2 or
            not np.isfinite(dist).all() or not np.isfinite(std).all() or
            max(std[:2, 0] / k.diagonal()[:2]) > .04 or
            not .90 < k[0, 0] / k[1, 1] < 1.1 or not .25 < k[0, 0] / max(size) < 3 or
            np.max(np.abs(k[:2, 2] / size - .5)) > .16):
        raise ValueError("Unreliable lens fit or high reprojection error. Retake sharper views.")
    return dict(k=k.tolist(), distortion=dist.ravel().tolist(), resolution=list(size),
                rms_px=float(rms), samples=len(samples), at=datetime.now(UTC).isoformat())


# A phone's main camera is about 26 mm (35 mm equivalent): its focal length is
# about this share of the picture's long side. Only used when the board can't tell.
TYPICAL_FOCAL = 0.75
ESTIMATE_SPREAD = 0.05  # largest uncertainty of a focal length read off one board view


def estimate_lens(xyz, uv, size):
    """A lens without the 12 ChArUco views: the focal length from one view of the
    shared GridBoard, with the centre in the middle of the picture and no
    distortion (phones correct most of it). A board seen nearly face-on can't
    tell the focal length; then a typical phone lens is assumed.
    Less exact than a full fit: expect distances a few percent off."""
    w, h = size
    typical = TYPICAL_FOCAL * max(size)
    guess = np.array([[typical, 0, (w - 1) / 2], [0, typical, (h - 1) / 2], [0, 0, 1.]])
    flags = (cv2.CALIB_USE_INTRINSIC_GUESS | cv2.CALIB_FIX_PRINCIPAL_POINT | cv2.CALIB_FIX_ASPECT_RATIO |
             cv2.CALIB_ZERO_TANGENT_DIST | cv2.CALIB_FIX_K1 | cv2.CALIB_FIX_K2 | cv2.CALIB_FIX_K3)
    source, k, rms = "typical", guess, None
    try:
        rms, fitted, _, _, _, std, _, _ = cv2.calibrateCameraExtended(
            [np.float32(xyz)], [np.float32(uv)], (w, h), guess.copy(), np.zeros(5), flags=flags)
        f = fitted[1, 1]
        if (np.isfinite(rms) and rms < 1.5 and np.isfinite(std).all() and std.ravel()[1] / f < ESTIMATE_SPREAD
                and .45 < f / max(size) < 1.3):
            source, k = "board", fitted
    except cv2.error:
        pass
    return dict(k=np.asarray(k).tolist(), distortion=[0.] * 5, resolution=list(size),
                rms_px=float(rms) if source == "board" else 0.0, samples=0,
                estimated=source, at=datetime.now(UTC).isoformat())


PRINTED_SIDE = BOARD["side"]  # m, the A3 print; a board shown on a tablet screen is smaller


def board_of(side):
    """The shared board as saved with a calibration: same markers, this marker side."""
    return dict(BOARD, side=round(float(side), 5), gap=round(float(side) * BOARD["gap"] / BOARD["side"], 5))


def same_board(a, b):
    return isinstance(a, dict) and isinstance(b, dict) and {k: v for k, v in a.items() if k not in ("side", "gap")} == \
        {k: v for k, v in b.items() if k not in ("side", "gap")} and a.get("side") == b.get("side")


def grid_points(gray, side=PRINTED_SIDE):
    params = aruco.DetectorParameters()
    params.cornerRefinementMethod = aruco.CORNER_REFINE_SUBPIX
    corners, ids, _ = aruco.ArucoDetector(GRID_DICT, params).detectMarkers(gray)
    if ids is None or not len(ids):
        raise ValueError("GridBoard not detected. Show the shared A3 board.")
    known = [np.asarray(p) * (side / PRINTED_SIDE) for p in GRID.getObjPoints()]
    pairs = [(known[i], c.reshape(4, 2)) for c, i in zip(corners, ids.ravel()) if 0 <= i < len(known)]
    if len(pairs) < 4 or len(set(ids.ravel())) != len(ids):
        raise ValueError("Show at least four unique GridBoard markers.")
    xyz, uv = (np.concatenate(a).astype(float) for a in zip(*pairs))
    if cv2.contourArea(cv2.convexHull(uv.astype(np.float32))) < 2500:
        raise ValueError("Board too small. Move closer or increase capture resolution.")
    return xyz, uv


def solve_pose(xyz, uv, k, distortion, height):
    # GridBoard +x right, +y down the page, +z into paper. World +Y up.
    board_to_world = np.array([[1., 0, 0, 0], [0, 0, -1, height], [0, 1, 0, 0], [0, 0, 0, 1]])
    _, rotations, translations, _ = cv2.solvePnPGeneric(xyz, uv, k, distortion, flags=cv2.SOLVEPNP_IPPE)
    candidates = []
    for r, t in zip(rotations, translations):
        if not np.isfinite(r).all() or not np.isfinite(t).all():
            continue
        r, t = cv2.solvePnPRefineLM(xyz, uv, k, distortion, r, t)
        b2c = np.eye(4)
        b2c[:3, :3], b2c[:3, 3] = cv2.Rodrigues(r)[0], t.ravel()
        pose = board_to_world @ np.linalg.inv(b2c)
        if pose[1, 3] <= height + .05 or (xyz @ b2c[2, :3] + t[2, 0]).min() <= 0:
            continue
        delta = cv2.projectPoints(xyz, r, t, k, distortion)[0].reshape(-1, 2) - uv
        rms = float(np.sqrt(np.mean(np.sum(delta**2, axis=1))))
        if np.isfinite(rms) and np.isfinite(pose).all():
            candidates.append((rms, pose))
    candidates.sort(key=lambda x: x[0])
    if not candidates or candidates[0][0] > 1.5:
        raise ValueError("Invalid board pose or high reprojection error. Check print and lens.")
    error, pose = candidates[0]
    for other_error, other in candidates[1:]:
        if other_error - error < .25 and moved(pose, other):
            raise ValueError("Ambiguous planar pose. Use a closer, more oblique view.")
    return pose, error


def moved(a, b):
    return (np.linalg.norm(a[:3, 3] - b[:3, 3]) > .08 or
            rotation_angle(a[:3, :3].T @ b[:3, :3]) > 2)


# Once calibrated, a camera keeps its pose. Smaller differences than this are
# measurement noise (a hand on the table, light changing) and change nothing.
SHIFT_M = .2
SHIFT_DEG = 6
SHIFT_ROUNDS = 3  # ...and it must look moved this many rounds in a row


def shifted(a, b):
    """Moved far enough that the calibration no longer holds."""
    return (np.linalg.norm(a[:3, 3] - b[:3, 3]) > SHIFT_M or
            rotation_angle(a[:3, :3].T @ b[:3, :3]) > SHIFT_DEG)


def drift(calibrated, live, rounds=0):
    """A non-blocking note when a camera no longer sits exactly where it was
    calibrated, or None. `rounds`: big shifts seen in a row so far."""
    if shifted(calibrated, live):
        return f"looks moved ({rounds}/{SHIFT_ROUNDS}), calibration kept"
    if moved(calibrated, live):
        return "slightly moved, calibration kept"
    return None


def stable_pose(samples, height, side=PRINTED_SIDE):
    if len(samples) < POSE_VIEWS:
        raise ValueError("Capture three fresh frames.")
    if any(moved(a, b) for a, _ in samples for b, _ in samples):
        raise ValueError("Camera or board moved. Stabilize and recalibrate.")
    # Medoid stays on SO(3) without averaging matrix entries.
    pose, error = min(samples, key=lambda x: sum(np.linalg.norm(x[0] - p) for p, _ in samples))
    inv = np.linalg.inv(pose)
    return dict(c2w=pose.tolist(), w2c=inv.tolist(), rotation=inv[:3, :3].tolist(),
                translation=inv[:3, 3].tolist(), rms_px=error, worst_px=max(e for _, e in samples),
                quality="stable", at=datetime.now(UTC).isoformat(), board=board_of(side), height=height)
