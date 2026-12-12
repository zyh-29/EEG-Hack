"""The recognition check's scoring (no models needed)."""

from __future__ import annotations

import asyncio
from pathlib import Path

import numpy as np

from scripts.check_recognition import Checked, better_rule, examine, find_photos, judge, report
from tests.test_items import ColourRecognizer, scene
from tests.test_watch import ScriptedVision, det

NAMES = ["keys", "wallet"]


def photo(expected: str | None, *boxes: tuple[str | None, float, float]) -> Checked:
    """boxes: (detector label, similarity to keys, similarity to wallet)"""
    sims = np.asarray([b[1:] for b in boxes], dtype=np.float32).reshape(len(boxes), 2)
    return Checked(expected, Path(expected or "other") / "1.jpg", [b[0] for b in boxes], NAMES, sims)


def test_judge() -> None:
    assert judge(photo("wallet", ("phone", 0.1, 0.8))).right
    assert judge(photo("wallet", ("wallet", 0.1, 0.2))).right  # the detector already knew it
    assert judge(photo("wallet", (None, 0.1, 0.2))).shown == []  # too weak to be reported
    assert judge(photo("wallet", ("phone", 0.8, 0.1))).wrong == ["keys"]
    assert judge(photo(None, ("phone", 0.1, 0.2))).right
    assert judge(photo(None, ("phone", 0.1, 0.8))).wrong == ["wallet"]
    assert not judge(photo("wallet")).right


def test_better_rule_needs_real_gain_and_no_new_mistakes() -> None:
    near = [photo("wallet", ("phone", 0.1, 0.42))] * 3  # just under the limit
    assert better_rule(near)[:2] == (0.40, 0.20)
    # Loosening to 0.40 would also claim this thing that isn't the user's.
    assert better_rule([*near, photo(None, ("book", 0.1, 0.45))]) is None
    assert better_rule(near[:1]) is None


def test_report_is_careful_with_few_photos() -> None:
    text = report([photo("wallet", ("phone", 0.1, 0.8)), photo("keys", ("phone", 0.1, 0.8))])
    assert "Named correctly: 1 of 2 (50%)" in text
    assert "keys was called wallet 1x" in text
    assert "Too few photos" in text


def test_examine_never_compares_a_photo_with_itself(tmp_path: Path) -> None:
    for folder, names in {"Red Thing": ["1.png", "2.png"], "blue": ["1.png"], "other": ["1.png", "x.heic"]}.items():
        (tmp_path / folder).mkdir()
        for n in names:
            colour = {"Red Thing": "red", "blue": "blue", "other": "green"}[folder]
            (tmp_path / folder / n).write_bytes(scene((0.4, 0.4, colour)))
    photos, skipped = find_photos(tmp_path)
    assert [p.name for p in skipped] == ["x.heic"]

    vision = ScriptedVision()
    vision.detections = [det("mug", 0.4, 0.4)]
    rec = ColourRecognizer(None)
    rec.load()
    checked, problems = asyncio.run(examine(photos, vision, rec, None))
    assert not problems
    by_name = {}
    for c in checked:
        by_name.setdefault(c.expected, []).append(c)
    assert all(judge(c).right for c in by_name["red thing"])
    assert "blue" not in by_name["blue"][0].names  # its only photo can't vouch for itself
    assert not judge(by_name["blue"][0]).right
    assert judge(by_name[None][0]).right
