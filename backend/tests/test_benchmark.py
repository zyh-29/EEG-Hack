import csv
import json
import io
import numpy as np
import pytest
from app.services.space.benchmark import measure
from tests.test_fixed_map import scene


def test_distances():
    _, p = scene()
    for c, xyz in zip(p.values(), [(0, 0, 0), (3, 0, 0), (0, 0, 4)]):
        pose = np.array(c["pose"]["c2w"])
        pose[:3, 3] = xyz
        c["pose"]["c2w"] = pose.tolist()
    m = measure(p, {"AB": 4, "BC": 4})
    assert m["pairs"]["AB"]["signed_m"] == -1 and m["pairs"]["AC"]["cm"] == 400
    assert m["pairs"]["BC"]["relative_pct"] == 25
    assert m["mae_m"] == m["rmse_m"] == m["max_m"] == 1
    assert measure(p, {})["rmse_m"] is None
    for bad in (0, -1, np.inf, np.nan):
        with pytest.raises(ValueError):
            measure(p, {"BC": bad})


def test_experiment(client, settings):
    _, p = scene()
    uid = str(settings.dev_user_id)
    space = client.app.state.container.space

    def call(action, **kwargs):
        return client.post("/api/space/benchmark", json=dict(action=action, **kwargs))

    assert call("start").status_code == 409
    space.switch_mode(uid, "demo", p)
    assert call("measure", truth={"AB": 0}).status_code == 422
    assert call("start", point=[0, 1, 2]).status_code == 422
    start = call("start", truth={"BC": 2}, item="cup", point=[0, 1, 2])
    assert start.is_success, start.text
    assert call("start").status_code == call("json").status_code == 409
    s = space._session(uid)
    assert space._session("other").experiment is None
    s.timing = {"frames": {"a": {"seq": 10}}}
    s.experiment.sample(s)
    s.timing["frames"]["a"]["seq"] = 11
    s.experiment.sample(s, "missing")
    s.experiment.sample(s, "missing")
    assert call("stop").json()["samples"] == 2
    s.experiment.sample(s)
    raw = call("json").json()["content"]
    out = json.loads(raw)
    assert (
        "image.data" not in raw
        and out["rounds"][0]["timing"]["frames"]["a"]["seq"] == 10
    )
    assert out["ended"] and out["rounds"][1]["warning"] == "missing"
    rows = list(csv.DictReader(io.StringIO(call("csv").json()["content"])))
    assert (
        len(rows) == 2
        and json.loads(rows[1]["metadata_json"])["distances"] == out["distances"]
    )
    assert call("reset").is_success and call("stop").status_code == 409
