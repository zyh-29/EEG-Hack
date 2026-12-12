import numpy as np

from app.schemas.observations import BoundingBox
from app.services.space.geometry_model import View
from app.services.space.layout import Layout, arrange
from app.services.space.objects import Sighting, merge_sightings, refine_centers
from tests.test_space_layout import patch, scan, track


def test_local_support_and_elevated_items():
    layout = Layout(fixed=True)
    layout.update(scan(patch([0, 1.3, 0], [1, 0, 0], [0, 0, 1], step=.03)))
    def item(y):
        return track(1, "mug", "item", [.5, y, .5], [.1]*3)
    assert np.isclose(arrange([item(1.38)], layout)[0][0].position[1], 1.30)
    assert arrange([item(1.7)], layout)[0][0].position[1] == 1.7
    assert arrange([item(.83)], Layout(fixed=True))[0][0].position[1] == .83
    monitor = track(3, "monitor", "furniture", [.5, 1.55, .5], [.5, .3, .1])
    assert arrange([monitor], layout)[0][0].position[1] == 1.55
    person = track(2, "person", "person", [.7, 0, .5], [.5, 1.8, .5])
    assert arrange([item(1.38), person], layout)[0][0].position[1] == 1.38
    chair = track(4, "chair", "furniture", [.5, .17, .5], [.5, .8, .5])
    assert arrange([chair], layout)[0][0].position[1] == 0


def test_one_stationary_item_from_two_independent_rays():
    observations = []
    for sign in (-1, 1):
        pose = np.eye(4)
        pose[:3, 3] = [sign, .8, 0]
        k = np.array([[100., 0, 100], [0, 100, 100], [0, 0, 1]])
        view = View(None, np.ones((200, 200)), None, k, pose)
        box = BoundingBox(x=.475-.25*sign, y=.475, width=.05, height=.05)
        sight = Sighting("mug", .9, np.array([-.09, .75, 2+.18*sign]), np.array([.1]*3), 0., 2., {str(sign)})
        observations.append((sight, box, view))
    groups = [[o[0]] for o in observations]
    assert len(merge_sightings(groups)) == 2
    refine_centers(observations)
    combined = merge_sightings(groups)
    assert len(combined) == 1
    assert np.allclose(combined[0].position, [0, .75, 2])
    assert len(merge_sightings([groups[0]*2])) == 2
