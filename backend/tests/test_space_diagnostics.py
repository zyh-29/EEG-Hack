from datetime import UTC, datetime, timedelta
from io import BytesIO
from types import SimpleNamespace

import numpy as np
from PIL import Image

from app.core.config import Settings
from app.schemas.watch import FrameSource
from app.services.space.geometry_model import View
from app.services.space.recording import Recorder, read_round
from app.services.space.space_service import SpaceService
from app.services.vision_service import MockVisionService
from app.services.watch_service import LiveImage, WatchService
from app.utils.image_processing import validate_image


def test_real_mesh_contribution_and_replay(tmp_path):
    image = np.random.default_rng(2).integers(0, 255, (160, 200, 3), dtype=np.uint8)
    buf = BytesIO()
    Image.fromarray(image).save(buf, "PNG")
    frame = validate_image(buf.getvalue(), buf.tell())
    src = FrameSource(device_id="a", environment_id="room", camera_role="camera_a",
                      frame_width=200, frame_height=160, frame_sequence=9, received_at=datetime.now(UTC))
    v = View(image, np.ones((160, 200)), np.ones((160, 200)),
             np.array([[200, 0, 100], [0, 200, 80], [0, 0, 1.]]), np.eye(4))
    service = SpaceService(Settings(app_env="test", space_record_rounds=10), None,
                           MockVisionService(), SimpleNamespace(infer=lambda images: [v] * len(images)))
    s = service._session("u")
    assert s.recorder is None
    s.recorder = Recorder(1, tmp_path)
    live = [LiveImage("a", None, None, 12, frame, src)]
    s.cameras, _, placed = service.solve_together(s, live, [[]])
    c = s.cameras[0]
    assert placed and c.triangles > 0 and not c.tracking and c.alignment_error is None
    assert c.sequence == 12 and c.frame_sequence == 9
    service.solve_together(s, live, [[]])
    files = list(s.recorder.directory.glob("*.npz"))
    assert len(files) == 1
    meta, restored, dets = read_round(files[0])
    assert restored == live and dets == [[]] and meta["world"]
    info = SimpleNamespace(device_id="a", last_seen=datetime.now(UTC)-timedelta(seconds=10), online=True)
    service.watch = SimpleNamespace(cameras=lambda uid: SimpleNamespace(cameras=[info]))
    diag = service._diagnostics("u", s)[0]
    assert diag.online and not diag.receiving and not diag.placed and diag.triangles > 0
    watch = WatchService(Settings(), None, None)
    from app.services.watch_service import DeviceState
    watch._devices["u", "a"] = DeviceState(latest_received=src)
    watch.live_frame("u", "a", frame)
    actual = watch.live_images("u")[0].source
    assert actual.environment_id == "room" and actual.frame_sequence is None and actual.captured_at is None
