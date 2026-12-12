import numpy as np
from scripts.compare_rig import fixture, project, truth
from app.services.space.multiview import associate, pair_matrices, sampson, triangulate


def test_calibrated_geometry():
    views = [v for _, _, v in fixture(2)[::2]]
    # Non-parallel camera axes, unequal pixel scales.
    import cv2

    views[1].c2w[:3, :3] = (
        views[1].c2w[:3, :3] @ cv2.Rodrigues(np.array([0.02, 0.05, 0.01]))[0]
    )
    views[1].k[0, 0] *= 0.8
    uv = np.array([project(v, truth[0]) for v in views])
    e, f = pair_matrices(*views[:2])
    assert np.linalg.matrix_rank(e) == 2
    assert sampson(f, uv[:1], uv[1:2])[0] < 1e-7
    assert sampson(f, uv[:1], uv[1:2] + [0, 20])[0] > 5
    x, m = triangulate(views[:2], uv[:2])
    assert np.allclose(x, truth[0]) and m["views"] == 2
    x, m = triangulate(views, uv + [[0.4, 0], [0.3, -0.2], [0.3, 0.3]])
    assert m["views"] == 3 and m["final_px"] <= m["initial_px"]
    x, m = triangulate(views, uv + [[0, 0], [0, 0], [14, 60]])
    assert m["rejected"] == 1 and np.allclose(x, truth[0])
    assert triangulate([views[0]] * 2, uv[[0, 0]]) is None
    assert triangulate(views, [project(v, [1, 1, 2]) for v in views]) is None
    assert triangulate(views, [project(v, [1, 1, -200]) for v in views]) is None


def test_two_similar_and_fallback():
    plain, diag = associate(fixture(8, False), [], 35, 0.4)
    assert len(plain) == 2 and diag["reasons"]["depth fallback"] == 1
    obs = fixture(8)
    seen, stats = associate(obs, [], 35, 0.4)
    assert len(seen) == 2 and all(len(s.cameras) == 3 for s in seen)
    assert all(m["views"] == 3 and 0 < m["score"] < 1 for m in stats["matches"])
    assert np.max(np.linalg.norm([s.position for s in seen] - truth, axis=1)) < 0.05
    obs[0][2].depth.fill(8)
    seen, stats = associate(obs, [], 35, 0.4)
    assert stats["reasons"]["depth conflict"] and len(seen) == 4
    obs = fixture(3)
    obs[2][0].name = "other laptop"
    seen, stats = associate(obs, [], 35, 0.4)
    assert len(seen) == 3 and stats["unmatched"] == 1
    seen, _ = associate(obs[:1], [], 35, 0.4)
    assert seen == [obs[0][0]]


def test_repeated_geometric_pairs_survive_first_established_round():
    from app.services.space.objects import Tracker

    tracker = Tracker()
    for n in range(6):
        obs = fixture(8)
        seen, _ = associate(obs, tracker.tracks, 35, 0.4)
        if n == 2:
            # A partial occlusion splits off one view for a round.
            seen[1].spatial_score = None
        tracks = tracker.update(seen, [v for _, _, v in obs[::2]], float(n + 1))
        if n >= 3:
            assert len(tracks) == 2 and all(
                t.established and t.spatial_score is not None for t in tracks
            )
            assert {t.id for t in tracks} == {1, 2}
