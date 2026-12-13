from types import SimpleNamespace
import struct

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.factory import create_app
from app.services.space.single import mesh
from tests.test_rig import camera, lens_image


def fake_view():
    depth = np.ones((32, 48))
    depth[:, 24:] = 2
    return SimpleNamespace(depth=depth, conf=np.ones_like(depth),
                           image=np.full((32, 48, 3), 180, np.uint8))


def test_single_masks_people_and_splits_depth_edges():
    view = fake_view()
    view.depth[0, 0] = np.nan
    surface = mesh(view, [[40, 0, 24], [0, 40, 16], [0, 0, 1]], (48, 32), [(0, 0, .25, 1)])
    assert np.isfinite(surface.vertices).all()
    assert np.ptp(surface.vertices[surface.triangles, 2], axis=1).max() == 0
    assert len(surface.vertices) < 48*32*.75
    assert (surface.vertices[:, 2] < 0).all()
    with pytest.raises(ValueError, match="visible surface"):
        mesh(view, np.eye(3), (48, 32), [(0, 0, 1, 1)])


def test_single_screen_to_surface_and_guards(settings, monkeypatch):
    with TestClient(create_app(settings)) as client:
        container = client.app.state.container
        cam = camera("a", lens_image(0), environment="solo")
        live = [cam]
        monkeypatch.setattr(container.watch, "rig_images", lambda user, env: live if env == "solo" else [])

        def post(action, rev=None, env="solo"):
            return client.post("/api/space/rig", json=dict(action=action, environment_id=env,
                                                           device_id="a", revision=rev))

        assert post("single").status_code == 422
        for i in range(12):
            live[0] = camera("a", lens_image(i), environment="solo")
            assert post("lens", i).status_code == 200
        assert post("status").json()["cameras"][0]["lens"]["rms_px"] < 1
        assert post("single", 11).status_code == 409
        assert post("single", env="other").status_code == 422
        assert post("start").status_code != 200

        async def detect(data):
            return []

        monkeypatch.setattr(container.space, "model", SimpleNamespace(status="ready", infer=lambda images: [fake_view()]))
        monkeypatch.setattr(container.space, "vision", SimpleNamespace(status="ready", detect_objects=detect))
        r = post("single", 12)
        assert r.status_code == 200, r.text[:100]
        n, m = struct.unpack_from("<II", r.content)
        assert n and m and len(r.content) == 8 + n*15 + m*12
        assert "no-store" in r.headers["cache-control"]
        assert post("status").json()["revision"] == 12
        live[0].source.rig_config = "f"*64
        assert post("single").status_code == 422
        live.clear()
        assert post("single").status_code == 422
