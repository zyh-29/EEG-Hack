from datetime import UTC, datetime, timedelta
import json

import pytest
from fastapi.testclient import TestClient

from app.factory import create_app
from app.repositories.calibration_repository import CalibrationRepository
from app.repositories.sqlite import LocalDatabase
from app.services.space.rig import RigDraft
from tests.test_rig import camera, lens_image
from tests.test_fixed_map import scene


def test_resume_disconnect_restart_and_conflicting_tabs(settings):
    def post(client, action, revision=None, env="demo"):
        return client.post("/api/space/rig", json=dict(action=action, environment_id=env,
                                                       revision=revision, device_id="a"))
    cam = camera("a", lens_image(0))
    with TestClient(create_app(settings)) as c:
        watch = c.app.state.container.watch
        watch.rig_images = lambda u, env: [cam] if env == "demo" else []
        first = post(c, "lens", 0).json()
        assert first["revision"] == 1 and first["cameras"][0]["samples"] == 1
        assert post(c, "restart", 0).status_code == 409
        assert post(c, "status", env="other").json()["draft_id"] is None
        assert post(c, "resume").json() == first
        watch.rig_images = lambda *a: []
        assert post(c, "lens", 1).status_code == 422
        assert post(c, "save", 1).json()["revision"] == 2
    with TestClient(create_app(settings)) as c:
        c.app.state.container.watch.rig_images = lambda *a: [cam]
        restored = post(c, "resume").json()
        assert restored["draft_id"] == first["draft_id"]
        assert restored["cameras"][0]["samples"] == 1
        cam.source.rig_config = "f"*64
        assert post(c, "resume").json()["cameras"][0]["mismatch"]
        assert post(c, "lens", 2).status_code == 422
        assert post(c, "reset_lens", 2).json()["cameras"][0]["samples"] == 0
        assert post(c, "restart", 3).json()["draft_id"] != first["draft_id"]
        assert post(c, "discard", 4).json()["draft_id"] is None
        assert post(c, "save", 1).status_code == 409


def test_partial_pose_and_validated_rig_are_independent(tmp_path):
    live, profiles = scene()
    repo = CalibrationRepository(LocalDatabase(tmp_path/"db"))
    repo.save("u", "demo", profiles)
    draft = RigDraft("demo", profiles)
    draft.shared(live, .74)
    assert repo.checkpoint("u", "demo", 0, draft.snapshot())
    assert repo.draft("other", "demo") == (0, {})
    revision, data = repo.draft("u", "demo")
    assert "image" not in json.dumps(data)
    loaded = RigDraft.restore("demo", data)
    assert len(loaded.poses) == 1
    with pytest.raises(ValueError, match="fresh"):
        loaded.shared(live, .74)
    assert not repo.checkpoint("u", "demo", revision-1, {}, profiles)
    assert repo.load("u", "demo") == profiles
    data["updated"] = (datetime.now(UTC)-timedelta(days=8)).isoformat()
    with pytest.raises(ValueError, match="expired"):
        RigDraft.restore("demo", data)
