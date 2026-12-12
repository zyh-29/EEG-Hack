"""Blur people in frames saved before privacy blurring existed (local storage).

New frames are blurred when they are saved. This script runs the detector over
older frames and blurs any people it finds, keeping detected items sharp.

Safe by default:
  * Without --apply it only reports what it would change.
  * With --apply, each original is first copied to data/originals-backup/
    (same relative path), then replaced with the blurred version.
  * Frames blurred when saved (metadata.people_blurred) or by an earlier run
    (data/originals-backup/blurred-frames.txt) are skipped.

Run from backend/ (stop nothing; it works alongside the running server):
  .venv/bin/python scripts/blur_existing_frames.py            # dry run
  .venv/bin/python scripts/blur_existing_frames.py --apply    # blur + back up
"""

from __future__ import annotations

import argparse
import asyncio
import io
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from PIL import Image  # noqa: E402

from app.core.config import Settings  # noqa: E402
from app.repositories import build_repositories  # noqa: E402
from app.services.vision_service import build_vision_service  # noqa: E402
from app.utils.image_processing import blur_regions, validate_image  # noqa: E402

PAGE = 100


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--apply", action="store_true", help="Actually write blurred images (with backup)")
    p.add_argument("--user-id", help="Only this user's frames (default: DEV_USER_ID)")
    args = p.parse_args()

    settings = Settings()
    if settings.storage_mode != "local":
        print("This script only handles STORAGE_MODE=local.", file=sys.stderr)
        return 2
    if settings.vision_mode == "mock":
        print("Needs VISION_MODE=yolo_world to find people.", file=sys.stderr)
        return 2

    data_dir = Path(settings.local_data_dir).resolve()
    frames_dir = data_dir / "frames"
    backup_dir = data_dir / "originals-backup"
    done_file = backup_dir / "blurred-frames.txt"  # frame ids this script already processed
    done = set(done_file.read_text().split()) if done_file.is_file() else set()
    user_id = str(args.user_id or settings.dev_user_id)

    repos = build_repositories(settings)
    vision = build_vision_service(settings)
    print("Loading detector…")
    vision.load()

    frames, offset = [], 0
    while batch := repos.frames.list(user_id, PAGE, offset):
        frames.extend(batch)
        offset += PAGE
    print(f"{len(frames)} frames for user {user_id}")

    changed = skipped = 0
    for frame in frames:
        if "people_blurred" in (frame.get("metadata") or {}) or frame["id"] in done:
            skipped += 1
            continue
        path = (frames_dir / frame["storage_path"]).resolve()
        if not path.is_relative_to(frames_dir) or not path.is_file():
            print(f"  missing  {frame['id']}")
            continue
        image = validate_image(path.read_bytes(), max(settings.max_upload_bytes, path.stat().st_size))
        detections = asyncio.run(vision.detect_objects(image.data))
        people = [d.bounding_box for d in vision.people(detections) if d.bounding_box]
        if not people:
            continue
        keep = [
            d.bounding_box
            for d in detections
            if d.bounding_box and d.name != "person" and d.confidence >= vision.min_confidence(d.name)
        ]
        changed += 1
        print(f"  {'blur' if args.apply else 'would blur'} {len(people)} person(s) in {frame['storage_path']}")
        if not args.apply:
            continue

        blurred = blur_regions(image, people, keep=keep)
        out = io.BytesIO()
        with Image.open(io.BytesIO(blurred.data)) as img:
            img.save(out, format=image.format, **({"quality": 90} if image.format == "JPEG" else {}))
        backup = backup_dir / frame["storage_path"]
        backup.parent.mkdir(parents=True, exist_ok=True)
        if not backup.exists():
            shutil.copy2(path, backup)
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_bytes(out.getvalue())
        tmp.replace(path)
        with done_file.open("a") as fh:
            fh.write(frame["id"] + "\n")

    verb = "Blurred" if args.apply else "Would blur"
    print(f"{verb} {changed} frame(s); {skipped} already blurred.")
    if args.apply and changed:
        print(f"Originals backed up under {backup_dir}")
    elif changed:
        print("Run again with --apply to write the changes.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
