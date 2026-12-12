"""Measure how often Recall names your own items correctly.

Put test photos in one folder per item, plus an optional "other" folder of
things that are NOT yours (to catch false claims):

    recall-check/
      wallet/  1.jpg 2.jpg ...
      keys/    1.jpg ...
      other/   1.jpg ...

Then, from backend/:

    .venv/bin/python scripts/check_recognition.py ~/Desktop/recall-check

Use new photos, one item in each, taken the way your cameras see things. They
go through the same detector and matching rule as Watch mode. Nothing is saved
or changed, and no photo leaves this computer.

Reference photos come from My items. If My items is empty (or with
--references folder), each photo is compared with the folder's other photos.
"""

from __future__ import annotations

import argparse
import asyncio
import io
import sys
import warnings
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from app.services.item_recognizer import (  # noqa: E402
    MIN_MARGIN,
    MIN_SIMILARITY,
    crop,
    decide,
    reference_crop,
)

OTHER = "other"
IMAGE_TYPES = {".jpg", ".jpeg", ".png", ".webp"}
SIMILARITIES = [round(0.30 + 0.05 * i, 2) for i in range(9)]  # 0.30 .. 0.70
MARGINS = [0.0, 0.05, 0.10, 0.15, 0.20]
MIN_PHOTOS_TO_TUNE = 20  # fewer than this can't justify changing the rule
MIN_GAIN = 2  # photos


@dataclass
class Checked:
    """One test photo after the slow part (detector + embeddings)."""

    expected: str | None  # None = not one of the user's items
    path: Path
    labels: list[str | None]  # detector's label per box; None = too weak to report
    names: list[str]  # item of each reference photo
    similarities: np.ndarray  # boxes x reference photos


@dataclass
class Result:
    right: bool  # the item was named correctly (for "other": nothing was claimed)
    wrong: list[str]  # names of the user's items given to something else
    shown: list[str]  # every name the app would show


def judge(photo: Checked, min_similarity: float = MIN_SIMILARITY, min_margin: float = MIN_MARGIN) -> Result:
    shown: list[str] = []
    wrong: list[str] = []
    for label, row in zip(photo.labels, photo.similarities, strict=True):
        match = decide(photo.names, row, min_similarity, min_margin) if photo.names else None
        name = match.name if match else label
        if name:
            shown.append(name)
        if match and match.name != photo.expected:
            wrong.append(match.name)
    right = not wrong if photo.expected is None else photo.expected in shown
    return Result(right, wrong, sorted(set(shown)))


def score(photos: list[Checked], min_similarity: float, min_margin: float) -> tuple[int, int]:
    """(items named correctly, photos where something got the wrong item's name)"""
    results = [(p, judge(p, min_similarity, min_margin)) for p in photos]
    return sum(r.right for p, r in results if p.expected), sum(bool(r.wrong) for _, r in results)


def better_rule(photos: list[Checked]) -> tuple[float, float, int, int] | None:
    """A (similarity, margin) that names clearly more items without more wrong names."""
    right, wrong = score(photos, MIN_SIMILARITY, MIN_MARGIN)
    best = None
    for s in SIMILARITIES:
        for m in MARGINS:
            r, w = score(photos, s, m)
            if r < right + MIN_GAIN or w > wrong:
                continue
            # Most correct, then fewest wrong, then the strictest (safest) rule.
            key = (r, -w, s, m)
            if best is None or key > best[0]:
                best = (key, (s, m, r, w))
    return best[1] if best else None


def find_photos(folder: Path) -> tuple[list[tuple[str | None, Path]], list[Path]]:
    """((item name, photo) pairs, files that can't be used)"""
    photos: list[tuple[str | None, Path]] = []
    skipped: list[Path] = []
    for sub in sorted(p for p in folder.iterdir() if p.is_dir() and not p.name.startswith(".")):
        name = " ".join(sub.name.split()).lower()
        for f in sorted(sub.iterdir()):
            if f.name.startswith(".") or f.is_dir():
                continue
            if f.suffix.lower() in IMAGE_TYPES:
                photos.append((None if name == OTHER else name, f))
            else:
                skipped.append(f)
    return photos, skipped


async def examine(photos, vision, recognizer, gallery) -> tuple[list[Checked], list[str]]:
    """Run the detector and embeddings. `gallery` = (names, matrix) from My items,
    or None to compare each photo with the folder's other photos."""
    from app.utils.image_processing import validate_image

    loaded, problems = [], []
    for expected, path in photos:
        try:
            data = validate_image(path.read_bytes(), 50 * 1024 * 1024).data  # also fixes rotation
        except Exception as exc:
            problems.append(f"{path.parent.name}/{path.name}: {exc}")
            continue
        detections = await vision.detect_objects(data)
        with Image.open(io.BytesIO(data)) as src:
            loaded.append((expected, path, src.convert("RGB"), detections))
        print(f"\r  {len(loaded)}/{len(photos)} photos", end="", flush=True)
    print()

    own = [i for i, (expected, *_) in enumerate(loaded) if expected]
    if gallery is None and own:
        references = recognizer.embed([reference_crop(loaded[i][2], loaded[i][3]) for i in own])

    checked = []
    for i, (expected, path, img, detections) in enumerate(loaded):
        targets = [d for d in detections if d.name != "person" and d.bounding_box]
        if gallery is not None:
            names, matrix = gallery
        else:
            keep = [k for k, j in enumerate(own) if j != i]  # never compare a photo with itself
            names = [loaded[own[k]][0] for k in keep]
            matrix = references[keep] if keep else None
        if targets and names:
            similarities = recognizer.embed([crop(img, d.bounding_box) for d in targets]) @ matrix.T
        else:
            similarities = np.zeros((len(targets), len(names)), dtype=np.float32)
        labels = [d.name if d.confidence >= vision.min_confidence(d.name) else None for d in targets]
        checked.append(Checked(expected, path, labels, names, similarities))
    return checked, problems


def report(photos: list[Checked]) -> str:
    lines = []
    results = [(p, judge(p)) for p in photos]
    items = sorted({p.expected for p in photos if p.expected})
    width = max([len(n) for n in items] + [len("(not yours)")])
    lines.append(f"{'':{width}}  photos  right  wrong name  missed")
    for name in items:
        mine = [r for p, r in results if p.expected == name]
        right, wrong = sum(r.right for r in mine), sum(bool(r.wrong) for r in mine)
        missed = sum(not r.right and not r.wrong for r in mine)
        lines.append(f"{name:{width}}  {len(mine):6}  {right:5}  {wrong:10}  {missed:6}")
    others = [r for p, r in results if p.expected is None]
    if others:
        claimed = sum(bool(r.wrong) for r in others)
        lines.append(f"{'(not yours)':{width}}  {len(others):6}  {len(others) - claimed:5}  {claimed:10}  {'-':>6}")

    if any(r.right and r.wrong for _, r in results):
        lines.append("(A photo can count as both right and wrong when it has more than one thing in it.)")

    own = [r for p, r in results if p.expected]
    if own:
        right = sum(r.right for r in own)
        lines.append(f"\nNamed correctly: {right} of {len(own)} ({right / len(own):.0%})")

    failures = [(p, r) for p, r in results if not r.right or r.wrong]
    if failures:
        lines.append("\nLook at these:")
        for p, r in failures:
            seen = ", ".join(r.shown) if r.shown else "nothing it could name"
            lines.append(f"  {p.path.parent.name}/{p.path.name}: {seen}")
        confused = Counter((p.expected, w) for p, r in failures if p.expected for w in set(r.wrong))
        for (a, b), n in confused.most_common(3):
            lines.append(f"  {a} was called {b} {n}x: add more photos of both in My items")

    lines.append(f"\nMatching rule now: similarity {MIN_SIMILARITY:.2f}, margin {MIN_MARGIN:.2f}")
    if len(own) < MIN_PHOTOS_TO_TUNE:
        lines.append(f"Too few photos to suggest a change (have {len(own)} of your items, need {MIN_PHOTOS_TO_TUNE}).")
    elif not others:
        lines.append('No suggestion: add an "other" folder first, or a looser rule could look better than it is.')
    elif suggestion := better_rule(photos):
        s, m, r, w = suggestion
        now_right, now_wrong = score(photos, MIN_SIMILARITY, MIN_MARGIN)
        lines.append(
            f"On these photos, similarity {s:.2f} and margin {m:.2f} would name {r} of {len(own)} correctly with"
            f" {w} wrong (now: {now_right} and {now_wrong}).\nCheck it on new photos before changing MIN_SIMILARITY / MIN_MARGIN in"
            " app/services/item_recognizer.py."
        )
    else:
        lines.append("No other setting did clearly better on these photos.")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Measure how often Recall names your own items correctly.")
    parser.add_argument("folder", type=Path, help='one sub-folder of photos per item, plus optional "other"')
    parser.add_argument("--references", choices=["my-items", "folder"], help="default: My items unless it's empty")
    args = parser.parse_args()

    folder = args.folder.expanduser()
    if not folder.is_dir():
        parser.error(f"{folder} is not a folder")
    photos, skipped = find_photos(folder)
    if skipped:
        print(f"Skipped {len(skipped)} file(s) that aren't JPEG, PNG or WebP (export iPhone HEIC photos as JPEG).")
    if not any(expected for expected, _ in photos):
        parser.error("no item photos found; make one sub-folder per item, e.g. wallet/ with photos in it")

    from app.core.config import Settings
    from app.repositories import build_repositories
    from app.services.item_recognizer import ItemRecognizer
    from app.services.yolo_world_service import YoloWorldVisionService

    settings = Settings()
    gallery = None
    if args.references != "folder":
        recognizer = ItemRecognizer(build_repositories(settings), settings.vision_device)
        names, matrix = recognizer._user_gallery(str(settings.dev_user_id))
        gallery = (names, matrix) if names else None
        if gallery is None and args.references == "my-items":
            parser.error("My items has no photos yet")
    else:
        recognizer = ItemRecognizer(SimpleNamespace(items=None), settings.vision_device)

    items = {expected for expected, _ in photos if expected}
    if gallery:
        print(f"Comparing with My items: {', '.join(sorted(set(gallery[0])))} ({len(gallery[0])} photos)")
        if missing := sorted(items - set(gallery[0])):
            print(f"Not in My items, skipped: {', '.join(missing)}. Folder names must match the item names.")
            photos = [(e, p) for e, p in photos if e is None or e not in missing]
            items -= set(missing)
            if not items:
                return 1
    else:
        print(
            "Comparing each photo with the folder's other photos (no My items used)."
            "\nShots taken moments apart look alike, so expect a higher score than in real use."
        )

    warnings.filterwarnings("ignore", message="xFormers")  # optional speed-up, not needed
    print("Loading models...")
    vision = YoloWorldVisionService(settings)
    vision.add_classes(sorted({*items, *(gallery[0] if gallery else [])}))  # as the app does
    vision.load()
    recognizer.load()
    if vision.status != "ready" or recognizer.status != "ready":
        print(f"ERROR: models not ready. {vision.error or ''}", file=sys.stderr)
        return 1

    checked, problems = asyncio.run(examine(photos, vision, recognizer, gallery))
    for p in problems:
        print(f"Could not read {p}")
    if not checked:
        return 1
    print("\n" + report(checked))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
