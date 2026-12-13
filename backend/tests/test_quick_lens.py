"""Fixed rig without the 12 ChArUco views: each lens is estimated from the shared
GridBoard, then the board rounds run as usual."""

from dataclasses import replace
from datetime import timedelta

import numpy as np
import pytest

from app.services.space.calibration import TYPICAL_FOCAL, estimate_lens, grid_points, solve_pose
from app.services.space.rig import RigDraft
from tests.test_calibration import D, K, render_grid
from tests.test_rig import camera

SIZE = (1920, 1080)


def view(tilt, distance=1.35):
    return render_grid(np.array([tilt, -.36, .18]), np.array([-.2, -.11, distance]))


@pytest.mark.parametrize("tilt,distance", [(.6, 1.5), (-.55, 1.35), (.72, 2.5), (.6, 2.0)])
def test_an_oblique_board_gives_the_focal_length(tilt, distance):
    lens = estimate_lens(*grid_points(view(tilt, distance)), SIZE)
    assert lens["estimated"] == "board"
    assert lens["k"][0][0] == pytest.approx(K[0, 0], rel=.04)
    assert lens["k"][0][2] == pytest.approx(959.5) and lens["distortion"] == [0.] * 5


def test_a_board_seen_face_on_falls_back_to_a_typical_phone_lens():
    face_on = render_grid(np.array([.02, .01, .1]), np.array([-.2, -.11, 2.5]))
    lens = estimate_lens(*grid_points(face_on), SIZE)
    assert lens["estimated"] == "typical"
    assert lens["k"][0][0] == pytest.approx(TYPICAL_FOCAL * 1920)
    assert lens["rms_px"] == 0.0


def test_estimated_lens_places_the_camera_close_to_a_full_fit():
    img = view(.37)
    lens = estimate_lens(*grid_points(img), SIZE)
    estimated, _ = solve_pose(*grid_points(img), np.array(lens["k"]), np.zeros(5), .74)
    exact, _ = solve_pose(*grid_points(img), K, D, .74)
    assert np.linalg.norm(estimated[:3, 3] - exact[:3, 3]) < .06  # metres, at 1.35 m


def test_three_phones_skip_the_lens_step_and_save_a_rig():
    rig = RigDraft("demo")
    live = [camera(d, view(tilt)) for d, tilt in zip("abc", [-.55, .37, .72])]
    for c in live:
        assert rig.estimate(c) == "board"
    assert rig.snapshot()["stage"] == "board"
    profiles = None
    for i in range(3):
        if i:
            live = [replace(c, source=c.source.model_copy(update={"received_at": c.source.received_at + timedelta(seconds=1)}))
                    for c in live]
        profiles = rig.shared(live, .74)
    assert profiles and set(profiles) == {"a", "b", "c"}
    rig.profiles, rig.pending = profiles, False
    assert rig.validated(live, .74) == profiles
    assert all(p["lens"]["estimated"] == "board" for p in profiles.values())


def test_estimating_replaces_collected_lens_views():
    rig = RigDraft("demo")
    c = camera("a", view(.6))
    rig.samples["a"] = ({}, [object()], [])
    rig.estimate(c)
    assert "a" not in rig.samples and "a" in rig.profiles


def test_estimating_needs_the_board_in_view():
    rig = RigDraft("demo")
    with pytest.raises(ValueError, match="GridBoard"):
        rig.estimate(camera("a", np.full((1080, 1920), 255, np.uint8)))


# --- the board on a tablet screen ---------------------------------------------------
TABLET = 0.061  # m: marker side on a 10.9-inch iPad, landscape


def render_small(r, t, side=TABLET):
    """The GridBoard with markers `side` across, as a tablet shows it."""
    import cv2

    from app.services.space.calibration import GRID, GRID_DICT, PRINTED_SIDE, aruco

    image = np.full((1080, 1920), 255, np.uint8)
    for i, xyz in enumerate(GRID.getObjPoints()):
        uv = cv2.projectPoints(np.asarray(xyz) * side / PRINTED_SIDE, r, t, K, D)[0].reshape(-1, 2)
        marker = aruco.generateImageMarker(GRID_DICT, i, 280)
        transform = cv2.getPerspectiveTransform(np.float32([[0, 0], [279, 0], [279, 279], [0, 279]]), uv)
        image = np.minimum(image, cv2.warpPerspective(marker, transform, (1920, 1080), borderValue=255))
    return image


def test_a_tablet_board_places_cameras_in_metres():
    import cv2

    r, t = np.array([.6, -.36, .18]), np.array([-.1, -.05, 1.2])
    img = render_small(r, t)
    pose, _ = solve_pose(*grid_points(img, TABLET), K, D, .75)
    expected = -cv2.Rodrigues(r)[0].T @ t
    assert np.linalg.norm(pose[:3, 3] - [expected[0], .75 - expected[2], expected[1]]) < .04
    # Read as the A3 print, the same picture puts the camera twice as far away.
    wrong, _ = solve_pose(*grid_points(img), K, D, .75)
    assert np.linalg.norm(wrong[:3, 3] - pose[:3, 3]) > .5


def test_three_phones_calibrate_on_a_tablet_and_the_rig_remembers_its_size():
    rig = RigDraft("demo")
    rig.use_board(TABLET)
    live = [camera(d, render_small(np.array([tilt, -.36, .18]), np.array([-.1, -.05, 1.1]))) for d, tilt in zip("abc", [-.55, .45, .72])]
    for c in live:
        rig.estimate(c)
    profiles = None
    for i in range(3):
        if i:
            live = [replace(c, source=c.source.model_copy(update={"received_at": c.source.received_at + timedelta(seconds=1)}))
                    for c in live]
        profiles = rig.shared(live, .75)
    assert all(p["pose"]["board"]["side"] == TABLET for p in profiles.values())
    rig.profiles, rig.pending = profiles, False
    assert rig.validated(live, .75) == profiles
    restored = RigDraft.restore("demo", rig.snapshot())
    assert restored.side == TABLET


def test_switching_boards_starts_the_rounds_over():
    rig = RigDraft("demo")
    rig.poses = [{"a": None}]
    rig.use_board(None)
    assert rig.poses
    rig.use_board(TABLET)
    assert rig.poses == [] and rig.side == TABLET


def test_a_rig_saved_with_the_print_still_validates():
    from app.services.space.calibration import BOARD, board_of, same_board

    assert same_board(BOARD, board_of(BOARD["side"]))
    assert not same_board(board_of(TABLET), board_of(BOARD["side"]))
