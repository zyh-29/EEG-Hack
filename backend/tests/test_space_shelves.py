"""Inventory shelves placed in the 3D space."""

from __future__ import annotations

import types

import numpy as np

from app.schemas.inventory import ShelfOut
from app.schemas.observations import BoundingBox
from app.services.space import space_service as service_module
from app.services.space.geometry import Similarity
from app.services.space.geometry_model import View
from app.services.space.space_service import Session, SpaceService
from app.services.space.shelves import panel

ZONE = BoundingBox(x=0.25, y=0.25, width=0.5, height=0.5)


def wall_view(slope: float = 0.0, shape=(120, 160)) -> View:
    """A camera at the origin looking along z at the plane z = 2 + slope * x."""
    h, w = shape
    k = np.array([[150.0, 0, w / 2], [0, 150.0, h / 2], [0, 0, 1]])
    u = np.arange(w) + 0.5
    depth = np.tile(2 / (1 - slope * (u - w / 2) / 150), (h, 1))
    return View(np.zeros((h, w, 3), np.uint8), depth, np.ones((h, w)), k, np.eye(4))


def shelf(state: str = "live", **values) -> ShelfOut:
    base = dict(id="s1", product="Cereal", device_id="cam", zone=ZONE, low_at=30, has_full=True, has_empty=True)
    return ShelfOut(**{**base, "state": state, "status": "low", "level": 20, **values})


def test_panel_lies_on_the_surface_the_camera_sees():
    for slope in (0.0, 0.5, -0.5):
        p = panel(ZONE, wall_view(slope))
        assert np.allclose(p[:, 2], 2 + slope * p[:, 0], atol=0.01)
        assert p[0, 0] < p[1, 0] and p[0, 1] < p[3, 1]  # left to right, top to bottom (camera y is down)


def test_things_in_front_do_not_tilt_the_panel():
    view = wall_view()
    view.depth[40:80, 50:70] = 1.6
    assert np.allclose(panel(ZONE, view)[:, 2], 2, atol=0.02)


def test_no_panel_without_reliable_depth():
    view = wall_view()
    view.blocked = np.ones(view.depth.shape, bool)  # someone fills the picture
    assert panel(ZONE, view) is None


def rig(monkeypatch, placed, shelves):
    service = SpaceService(None, None, None, None)  # type: ignore[arg-type]
    s = Session(types.SimpleNamespace(update=lambda images: types.SimpleNamespace(placed=placed, map_changed=False)))
    s.shelves, s.frame = shelves, Similarity(2.0, np.eye(3), np.array([0.0, 1.0, 0.0]))
    return service, s


def test_shelf_is_reported_in_room_coordinates_and_stays_when_the_view_changes(monkeypatch):
    placement = types.SimpleNamespace(view=wall_view(), moving=False)
    service, s = rig(monkeypatch, {"cam": placement}, [shelf()])
    service._map(s, [])
    (out,) = service_module._shelves_out(s)
    assert (out.product, out.status, out.level) == ("Cereal", "low", 20)
    assert np.allclose([c[2] for c in out.corners], 4, atol=0.02)  # twice the map's size

    placement.view = wall_view(0.5)
    s.shelves = [shelf("view_changed")]
    service._map(s, [])
    assert service_module._shelves_out(s)[0].corners == out.corners
    s.shelves = []  # deleted in Inventory
    assert service_module._shelves_out(s) == []


def test_unplaced_camera_gives_no_shelf(monkeypatch):
    service, s = rig(monkeypatch, {}, [shelf()])
    service._map(s, [])
    assert service_module._shelves_out(s) == []
