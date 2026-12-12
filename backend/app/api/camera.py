"""POST /api/camera/capture — store a frame, run vision, persist observations."""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, File, Form, UploadFile, status

from app.api.deps import AppContainer, Memory, UserId, Vision
from app.core.errors import ConfigurationError, InvalidImageError
from app.schemas.observations import CaptureResponse
from app.schemas.vision import DetectedObject, VisionResult
from app.utils.image_processing import blur_regions, validate_image

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/camera", tags=["camera"])


def _clean(value: str | None) -> str | None:
    value = " ".join((value or "").split())
    return value or None


@router.post("/capture", response_model=CaptureResponse, status_code=status.HTTP_201_CREATED)
async def capture(
    user_id: UserId,
    memory: Memory,
    vision: Vision,
    container: AppContainer,
    image: Annotated[UploadFile, File(description="JPEG, PNG or WebP frame")],
    location_name: Annotated[str | None, Form(max_length=120)] = None,
    object_label: Annotated[
        str | None, Form(max_length=120, description="Manual label for development")
    ] = None,
    captured_at: Annotated[datetime | None, Form()] = None,
    include_demo_detections: Annotated[
        bool, Form(description="Add canned mock detections (demo data only)")
    ] = False,
) -> CaptureResponse:
    settings = container.settings
    data = await image.read(settings.max_upload_bytes + 1)
    validated = await asyncio.to_thread(validate_image, data, settings.max_upload_bytes)

    now = datetime.now(UTC)
    captured = captured_at or now
    if captured.tzinfo is None:
        captured = captured.replace(tzinfo=UTC)
    if captured > now + timedelta(minutes=5):
        raise InvalidImageError("captured_at cannot be in the future.")

    location = _clean(location_name)
    label = _clean(object_label)

    # 1. Vision analysis first, so people can be blurred before anything is stored.
    #    (mock does not analyze; see VisionResult.analyzed)
    result: VisionResult | None
    try:
        recognizer = container.recognizer
        refine = (
            (lambda img, dets: recognizer.refine(user_id, img, dets)) if recognizer else None
        )
        result = await vision.analyze_frame(
            validated.data, include_demo=include_demo_detections, refine=refine
        )
    except Exception:
        logger.exception("Vision analysis failed for uploaded frame")
        result = None
        if settings.privacy_blur_people:
            # Nobody checked the picture for people, so it must not be kept.
            raise ConfigurationError("The picture could not be checked for people, so it was not saved. Try again.") from None
    people_blurred = 0
    if result and result.people and settings.privacy_blur_people:
        validated = await asyncio.to_thread(
            blur_regions,
            validated,
            result.people,
            keep=vision.sharp_boxes(result.objects),
        )
        people_blurred = len(result.people)

    # 2. Save image + frame record (file is removed if the insert fails).
    frame = await asyncio.to_thread(
        memory.create_frame,
        user_id,
        validated,
        captured,
        location,
        {
            "original_filename": image.filename,
            "format": validated.format,
            "size_bytes": len(validated.data),
            "vision_mode": vision.name,
            "manual_label": label,
            "people_blurred": people_blurred,
        },
    )

    detections: list[DetectedObject] = []
    if label:
        detections.append(
            DetectedObject(name=label, location=location, confidence=1.0, source="manual")
        )
    if result:
        detections.extend(result.objects)

    # 3. Persist observations; roll back the frame + image if that fails.
    try:
        await asyncio.to_thread(memory.save_observations, user_id, frame, detections)
        await asyncio.to_thread(
            memory.mark_frame, user_id, frame["id"], "completed" if result else "vision_failed"
        )
    except Exception:
        await asyncio.to_thread(memory.discard_frame, user_id, frame)
        raise

    frame_out = await asyncio.to_thread(memory.get_memory, user_id, frame["id"])
    if result is None:
        note = "Recall couldn’t look for things in this picture. The picture and your label were saved."
    elif result.analyzed:
        note = "Recall looked for things it knows in this picture."
    else:
        note = result.note
    return CaptureResponse(
        frame=frame_out,
        scene_description=result.scene_description if result else None,
        vision_mode=vision.name,
        analysis_note=note,
        observations_created=len(detections),
    )
