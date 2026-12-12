"""My items: enroll reference photos of the user's own things, fix labels.

Recognition runs locally (DINOv2); nothing leaves the machine.
"""

from __future__ import annotations

import asyncio
import io
import logging
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, File, Form, Response, UploadFile, status
from PIL import Image

from app.api.deps import AppContainer, Billing, UserId
from app.core.errors import ConfigurationError, InvalidImageError, NotFoundError
from app.schemas.items import FromObservationRequest, ItemList, ItemOut, ItemSampleOut
from app.services.item_recognizer import ItemRecognizer, crop
from app.utils.image_processing import validate_image

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/items", tags=["items"])


def _recognizer(container) -> ItemRecognizer:
    rec = container.recognizer
    if rec is None:
        raise ConfigurationError(
            "Item recognition needs VISION_MODE=yolo_world and ITEM_RECOGNITION=true."
        )
    if rec.status != "ready":
        rec.load()  # first use, or the warm-up hasn't finished
    if rec.status != "ready":
        raise ConfigurationError("The item recognizer model could not be loaded; see backend logs.")
    return rec


def _clean_name(name: str) -> str:
    name = " ".join(name.split()).lower()
    if not name:
        raise InvalidImageError("Give the item a name.")
    return name


@router.get("", response_model=ItemList)
async def list_items(user_id: UserId, container: AppContainer) -> ItemList:
    rec = container.recognizer
    rows = await asyncio.to_thread(container.repos.items.list, user_id)
    grouped: dict[str, list[ItemSampleOut]] = {}
    for r in rows:
        grouped.setdefault(r["name"], []).append(
            ItemSampleOut(
                id=r["id"],
                image_url=f"/api/items/samples/{r['id']}/image",
                source=r["source"],
                created_at=r["created_at"],
            )
        )
    return ItemList(
        status=rec.status if rec else "disabled",
        items=[ItemOut(name=n, samples=s) for n, s in grouped.items()],
    )


@router.post("/photos", response_model=ItemSampleOut, status_code=status.HTTP_201_CREATED)
async def add_photo(
    user_id: UserId,
    container: AppContainer,
    name: Annotated[str, Form(min_length=1, max_length=60)],
    image: Annotated[UploadFile, File(description="Photo of the item (fill most of the frame)")],
    billing: Billing,
) -> ItemSampleOut:
    """Add a reference photo. The item is located with the detector (largest
    confident box that isn't a person); if nothing is found, the centre is used."""
    await asyncio.to_thread(billing.require, user_id, "my_items")
    rec = await asyncio.to_thread(_recognizer, container)
    settings = container.settings
    data = await image.read(settings.max_upload_bytes + 1)
    validated = await asyncio.to_thread(validate_image, data, settings.max_upload_bytes)
    detections = await container.vision.detect_objects(validated.data)

    with Image.open(io.BytesIO(validated.data)) as src:
        img = src.convert("RGB")
    candidates = [
        d for d in detections
        if d.name != "person" and d.bounding_box and d.bounding_box.width * d.bounding_box.height >= 0.01
    ]
    if candidates:
        best = max(candidates, key=lambda d: d.confidence * (d.bounding_box.width * d.bounding_box.height) ** 0.5)
        item = crop(img, best.bounding_box)
    else:
        w, h = img.size
        item = img.crop((int(w * 0.1), int(h * 0.1), int(w * 0.9), int(h * 0.9)))
    row = await asyncio.to_thread(
        rec.add_sample, user_id, _clean_name(name), item, "photo", container.storage
    )
    await asyncio.to_thread(container.vision.add_classes, [row["name"]])
    return _sample_out(row)


@router.post("/from-observation", response_model=ItemSampleOut, status_code=status.HTTP_201_CREATED)
async def from_observation(
    body: FromObservationRequest, user_id: UserId, container: AppContainer, billing: Billing
) -> ItemSampleOut:
    """'This is my <name>': relabel a sighting and keep its crop as a reference photo,
    so the same mistake isn't repeated."""
    await asyncio.to_thread(billing.require, user_id, "my_items")
    rec = await asyncio.to_thread(_recognizer, container)
    memory = container.memory
    name = _clean_name(body.name)
    obs = await asyncio.to_thread(memory.repos.observations.get, user_id, str(body.observation_id))
    if not obs:
        raise NotFoundError("Observation not found.")
    data, _ = await asyncio.to_thread(memory.get_frame_image, user_id, obs["frame_id"])
    with Image.open(io.BytesIO(data)) as src:
        img = src.convert("RGB")
    box = obs.get("bounding_box")
    from app.schemas.observations import BoundingBox

    item = crop(img, BoundingBox(**box) if box else None)
    row = await asyncio.to_thread(rec.add_sample, user_id, name, item, "correction", container.storage)
    await asyncio.to_thread(container.vision.add_classes, [name])
    await asyncio.to_thread(memory.relabel_observation, user_id, str(body.observation_id), name)
    return _sample_out(row)


@router.get("/samples/{sample_id}/image")
async def sample_image(sample_id: UUID, user_id: UserId, container: AppContainer) -> Response:
    row = await asyncio.to_thread(container.repos.items.get, user_id, str(sample_id))
    if not row:
        raise NotFoundError("Sample not found.")
    data = await asyncio.to_thread(container.storage.download, row["storage_path"])
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})


@router.delete("/samples/{sample_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_sample(sample_id: UUID, user_id: UserId, container: AppContainer) -> Response:
    row = await asyncio.to_thread(container.repos.items.get, user_id, str(sample_id))
    if not row:
        raise NotFoundError("Sample not found.")
    await asyncio.to_thread(container.repos.items.delete, user_id, str(sample_id))
    _remove_files(container, [row])
    if container.recognizer:
        container.recognizer.invalidate(user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{name}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_item(name: str, user_id: UserId, container: AppContainer) -> Response:
    """Forget an item's reference photos (past memories keep their labels)."""
    rows = await asyncio.to_thread(container.repos.items.delete_item, user_id, name)
    if not rows:
        raise NotFoundError("No item with that name.")
    _remove_files(container, rows)
    if container.recognizer:
        container.recognizer.invalidate(user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _remove_files(container, rows) -> None:
    for r in rows:
        try:
            container.storage.delete(r["storage_path"])
        except Exception:
            logger.warning("Could not delete item sample file %s", r["storage_path"], exc_info=True)


def _sample_out(row) -> ItemSampleOut:
    return ItemSampleOut(
        id=row["id"],
        image_url=f"/api/items/samples/{row['id']}/image",
        source=row["source"],
        created_at=row["created_at"],
    )
