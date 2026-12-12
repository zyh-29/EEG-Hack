from datetime import UTC, datetime, timedelta
from dataclasses import replace

import cv2
import numpy as np
import pytest

from app.repositories.calibration_repository import CalibrationRepository
from app.repositories.sqlite import LocalDatabase
from app.schemas.watch import FrameSource
from app.services.space.calibration import LENS
from app.services.space.rig import RigDraft
from app.services.watch_service import LiveImage
from app.utils.image_processing import validate_image
from tests.test_calibration import K, D, render_grid


def camera(name, image, seq=1, environment="demo"):
    raw = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 95])[1].tobytes()
    img = validate_image(raw, len(raw))
    src = FrameSource(device_id=name, camera_role=f"camera_{name}", environment_id=environment,
                      received_at=datetime.now(UTC)+timedelta(seconds=seq), rig_config="a"*64,
                      frame_width=img.width, frame_height=img.height)
    return LiveImage(name, None, None, seq, img, src)


def lens_image(i):
    board = LENS.generateImage((1472, 920))
    xyz = np.float32([[0, 0, 0], [.368, 0, 0], [.368, .23, 0], [0, .23, 0]])
    r = np.array([.26*(-1)**i, .3*(-1)**(i//2), .12*(i%3-1)])
    center = np.array([.14*(i%3-1), .085*(i//3-1.5), .57+.07*(i%4)])
    t = center - cv2.Rodrigues(r)[0] @ xyz.mean(0)
    uv = cv2.projectPoints(xyz, r, t, K, D)[0].reshape(-1, 2)
    transform = cv2.getPerspectiveTransform(np.float32([[0, 0], [1471, 0], [1471, 919], [0, 919]]), uv)
    return cv2.warpPerspective(board, transform, (1920, 1080), borderValue=255)


def test_draft_real_detectors_storage_isolation_and_stale_frames(tmp_path):
    rig = RigDraft("demo")
    for i in range(12):
        rig.lens(camera("a", lens_image(i)))
    assert abs(rig.profiles["a"]["lens"]["k"][0][0] - 1250) < 20
    with pytest.raises(ValueError, match="Similar"):
        rig.lens(camera("a", lens_image(11)))
    live = []
    for d, tilt in zip("abc", [-.55, .37, .72]):
        img = render_grid(np.array([tilt, -.36, .18]), np.array([-.2, -.11, 1.35]))
        live.append(camera(d, img))
        if d != "a":
            from app.services.space.rig import config
            rig.profiles[d] = dict(config=config(live[-1]), lens=rig.profiles["a"]["lens"])
    assert rig.shared(live, .74) is None
    with pytest.raises(ValueError, match="fresh"):
        rig.shared(live, .74)
    for i in range(2):
        live = [replace(c, source=c.source.model_copy(update={"received_at": c.source.received_at+timedelta(seconds=1)}))
                for c in live]
        profiles = rig.shared(live, .74)
    path = tmp_path / "recall.db"
    CalibrationRepository(LocalDatabase(path)).save("user", "demo", profiles)
    repo = CalibrationRepository(LocalDatabase(path))
    assert not repo.load("other", "demo") and not repo.load("user", "different")
    saved = RigDraft("demo", repo.load("user", "demo"))
    assert saved.validated(live, .74) == profiles
    with pytest.raises(ValueError, match="height changed"):
        saved.validated(live, 0)
    saved.shared(live, 0)
    with pytest.raises(ValueError, match="Finish"):
        saved.validated(live)
    saved = RigDraft("demo", repo.load("user", "demo"))
    for change in (dict(screen_angle_deg=90), dict(rig_config="b"*64), dict(environment_id="other")):
        with pytest.raises(ValueError):
            saved.validated([replace(live[0], source=live[0].source.model_copy(update=change)), *live[1:]])


def test_api_uses_full_frame_even_with_live_preview(client, make_image):
    def send(path, data, size):
        return client.post("/api/watch/"+path, data=data, files={"image": ("x.jpg", make_image(size=size), "image/jpeg")})
    data = dict(device_id="phone", environment_id="demo", camera_role="camera_a", rig_config="b"*64)
    assert send("frame", data, (1280, 720)).is_success
    assert send("live-frame", dict(device_id="phone"), (640, 360)).is_success
    def post(**fields):
        return client.post("/api/space/rig", json=dict(environment_id="demo", **fields))
    assert post(action="status").json()["cameras"][0]["size"] == [1280, 720]
    assert post(action="pose", height_m=-1).status_code == 422
    assert post(action="pose").status_code == 422
    assert "ChArUco" in post(action="lens", device_id="phone").json()["detail"]
    data.pop("rig_config")
    assert send("frame", data, (960, 540)).is_success
    assert not post(action="status").json()["cameras"]
