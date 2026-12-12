"""From backend: python -m scripts.replay_space data/space-recordings/<id> [--inspect]."""
import argparse
import json
from pathlib import Path

from app.core.config import Settings
from app.services.space.geometry_model import GeometryModel
from app.services.space.recording import read_round
from app.services.space.space_service import SpaceService
from app.services.vision_service import MockVisionService


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--inspect", action="store_true", help="Print saved results without loading DA3")
    args = parser.parse_args()
    paths = sorted(args.directory.glob("*.npz"))
    if not paths:
        parser.error("No saved rounds")
    settings = Settings(space_record_rounds=0)
    if not args.inspect:
        model = GeometryModel(settings.vision_models_dir, settings.vision_device)
        if not model.path.is_file():
            parser.error("Offline replay requires cached DA3 weights in VISION_MODELS_DIR")
        model.load()
        vision = MockVisionService()
        vision.report_confidence = settings.vision_confidence
        vision.class_thresholds = settings.vision_thresholds
        service = SpaceService(settings, None, vision, model)
        session = service._session("offline")
    for path in paths:
        meta, live, detections = read_round(path)
        if args.inspect:
            print(json.dumps(meta))
            continue
        profiles = meta.get("profiles")
        version = next(iter(profiles.values()))["version"] if profiles else None
        current = next(iter(session.map.profiles.values()))["version"] if session.environment else None
        if version != current:
            service.switch_mode("offline", live[0].source.environment_id if profiles else None, profiles)
            session = service._session("offline")
        try:
            cameras, tracks, _ = service.solve_together(session, live, detections)
        except ValueError as e:
            print(json.dumps(dict(round=path.stem, rejected=str(e))))
            continue
        print(json.dumps(dict(round=path.stem, scale=session.frame.scale if session.frame else None,
                              cameras=[c.model_dump(mode="json") for c in cameras],
                              objects=[(t.name, t.position.tolist()) for t in tracks],
                              supports=[t.height for t in session.layout.slabs])))


if __name__ == "__main__":
    main()
