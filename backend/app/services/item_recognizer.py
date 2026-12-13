"""Recognize the user's own items in detections ("this is MY wallet").

YOLO-World finds where objects are and guesses a generic label. This service
then checks each detected box against reference photos the user enrolled
(My items), using DINOv2 image embeddings, which are good at telling one
specific object from look-alikes. A clear match renames the detection to the
user's item: e.g. the detector's "computer mouse" becomes "airpods".

Matching is nearest-neighbour: a box's score for an item is its best cosine
similarity to any of that item's samples. A rename needs both a high score and
a clear margin over the next item, so ambiguous boxes keep the detector's label.
Thresholds were calibrated on real frames from this project's cameras
(DINOv2 ViT-S/14: same item ~0.58 mean, different items ~0.20 mean).

Runs locally; the only network access is the one-time weight download (~85 MB).
"""

from __future__ import annotations

import asyncio
import io
import logging
import threading
import uuid
from dataclasses import dataclass
from typing import TYPE_CHECKING

import numpy as np
from PIL import Image

from app.repositories.base import Row, utc_now_iso
from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject
from app.utils.spatial import iou

if TYPE_CHECKING:
    from app.repositories import Repositories

logger = logging.getLogger(__name__)

MODEL = "dinov2_vits14"
MIN_SIMILARITY = 0.50  # best sample similarity needed to call it the user's item
MIN_MARGIN = 0.10  # ...and this much better than the next-best item
# Calibrated on real crops (2 photos per item): 85% recognized, 0 wrong items,
# 0 false claims on unenrolled objects. 0.40 caught more but mislabeled others.
CROP_PADDING = 0.05  # include a little context around the box
SAMPLE_SIZE = 320  # stored thumbnail size (longest side)


@dataclass
class Match:
    name: str
    score: float


class ItemRecognizer:
    def __init__(self, repos: Repositories, device: str = "auto") -> None:
        self.repos = repos
        self.wanted_device = device  # VISION_DEVICE: auto | cpu | cuda | mps
        self.device = "cpu"
        self.status = "not_loaded"  # not_loaded | ready | error
        self._model = None
        self._lock = threading.Lock()
        self._gallery: dict[str, tuple[list[str], object]] = {}  # user -> (names, matrix)

    # --- model ------------------------------------------------------------
    def load(self) -> None:
        with self._lock:
            if self._model is not None:
                return
            try:
                import torch
                import torchvision.transforms as T

                from app.core.device import pick_device

                # auto: NVIDIA GPU if present. On Apple Silicon this small model
                # is faster on the CPU than on MPS (117 vs 289 ms for 8 crops).
                wanted = self.wanted_device
                if wanted == "auto":
                    wanted = "cuda" if torch.cuda.is_available() else "cpu"
                self.device = pick_device(torch, wanted)
                model = torch.hub.load("facebookresearch/dinov2", MODEL, verbose=False)
                model = model.to(self.device).eval()
                self._torch = torch
                self._prep = T.Compose(
                    [
                        T.Resize(224, interpolation=T.InterpolationMode.BICUBIC),
                        T.CenterCrop(224),
                        T.ToTensor(),
                        T.Normalize((0.485, 0.456, 0.406), (0.229, 0.224, 0.225)),
                    ]
                )
                self._model = model
                self.status = "ready"
                logger.info("Item recognizer ready (%s on %s)", MODEL, self.device)
            except Exception:
                self.status = "error"
                logger.exception("Item recognizer unavailable; detector labels are used as-is")

    def embed(self, images: list[Image.Image]) -> np.ndarray:
        """L2-normalized embeddings (numpy, float32), one row per image."""
        with self._lock:
            torch = self._torch
            batch = torch.stack([self._prep(img.convert("RGB")) for img in images]).to(self.device)
            with torch.no_grad():
                out = self._model(batch).float()
        out = out / out.norm(dim=1, keepdim=True)
        return out.cpu().numpy().astype(np.float32)

    def patches(self, images: list[Image.Image], grid: tuple[int, int]) -> np.ndarray:
        """L2-normalized features of each patch in a columns x rows grid
        (images x patches x d, row by row). Images are stretched to the grid."""
        cols, rows = grid
        size = (cols * 14, rows * 14)  # the model's patch is 14 px
        with self._lock:
            torch = self._torch
            normalize = self._prep.transforms[-1]
            pixels = np.stack([np.asarray(i.convert("RGB").resize(size, Image.Resampling.BICUBIC)) for i in images])
            batch = normalize(torch.from_numpy(pixels).permute(0, 3, 1, 2).float() / 255).to(self.device)
            with torch.no_grad():
                out = self._model.forward_features(batch)["x_norm_patchtokens"].float()
        out = out / out.norm(dim=2, keepdim=True)
        return out.cpu().numpy().astype(np.float32)

    # --- gallery ----------------------------------------------------------
    def invalidate(self, user_id: str) -> None:
        self._gallery.pop(user_id, None)

    def _user_gallery(self, user_id: str):
        cached = self._gallery.get(user_id)
        if cached is not None:
            return cached
        rows = [r for r in self.repos.items.list(user_id) if r.get("model") == MODEL]
        if rows:
            matrix = np.asarray([r["embedding"] for r in rows], dtype=np.float32)
            entry = ([r["name"] for r in rows], matrix)
        else:
            entry = ([], None)
        self._gallery[user_id] = entry
        return entry

    def best_matches(self, user_id: str, crops: list[Image.Image]) -> list[Match | None]:
        names, matrix = self._user_gallery(user_id)
        if matrix is None or not crops:
            return [None] * len(crops)
        sims = self.embed(crops) @ matrix.T  # crops x samples
        return [decide(names, row) for row in sims]

    # --- runtime ----------------------------------------------------------
    async def refine(
        self, user_id: str, image: bytes, detections: list[DetectedObject]
    ) -> list[DetectedObject]:
        """Rename detections that clearly show one of the user's items."""
        if self.status != "ready":
            return detections
        targets = [d for d in detections if d.name != "person" and d.bounding_box]
        if not targets:
            return detections
        try:
            matches = await asyncio.to_thread(self._match_boxes, user_id, image, targets)
        except Exception:
            logger.exception("Item recognition failed; keeping detector labels")
            return detections
        renamed = {
            id(d): d.model_copy(update={"name": m.name, "identity_score": float(m.score), "confidence": max(d.confidence, round(m.score, 3))})
            for d, m in zip(targets, matches, strict=True)
            if m is not None
        }
        if renamed:
            logger.info(
                "Recognized: %s",
                ", ".join(f"{d.name}->{renamed[id(d)].name} ({renamed[id(d)].confidence:.2f})"
                          for d in targets if id(d) in renamed),
            )
        return _dedupe([renamed.get(id(d), d) for d in detections])

    def _match_boxes(self, user_id: str, image: bytes, targets: list[DetectedObject]) -> list[Match | None]:
        if self._user_gallery(user_id)[1] is None:
            return [None] * len(targets)
        with Image.open(io.BytesIO(image)) as src:
            img = src.convert("RGB")
        return self.best_matches(user_id, [crop(img, d.bounding_box) for d in targets])

    # --- enrollment -------------------------------------------------------
    def add_sample(
        self, user_id: str, name: str, item_image: Image.Image, source: str, storage
    ) -> Row:
        """Store one reference image of `name` (already cropped to the item)."""
        vec = self.embed([item_image])[0].tolist()  # numpy row -> list[float]
        thumb = item_image.convert("RGB")
        thumb.thumbnail((SAMPLE_SIZE, SAMPLE_SIZE))
        buf = io.BytesIO()
        thumb.save(buf, format="JPEG", quality=88)
        sample_id = str(uuid.uuid4())
        path = f"{user_id}/items/{sample_id}.jpg"
        storage.upload(path, buf.getvalue(), "image/jpeg")
        row = self.repos.items.create(
            {
                "id": sample_id,
                "user_id": user_id,
                "name": " ".join(name.split()).lower(),
                "embedding": [round(x, 6) for x in vec],
                "model": MODEL,
                "storage_path": path,
                "source": source,
                "created_at": utc_now_iso(),
            }
        )
        self.invalidate(user_id)
        return row


def decide(
    names: list[str],
    similarities: np.ndarray,
    min_similarity: float = MIN_SIMILARITY,
    min_margin: float = MIN_MARGIN,
) -> Match | None:
    """The item one box shows, from its similarity to each reference photo
    (`names[i]` is the item in photo i), or None when it isn't clear enough."""
    per_item: dict[str, float] = {}
    for name, score in zip(names, similarities, strict=True):
        per_item[name] = max(float(score), per_item.get(name, -1.0))
    ranked = sorted(per_item.items(), key=lambda kv: (-kv[1], kv[0]))
    if not ranked:
        return None
    name, best = ranked[0]
    second = ranked[1][1] if len(ranked) > 1 else 0.0
    return Match(name, best) if best >= min_similarity and best - second >= min_margin else None


def reference_crop(img: Image.Image, detections: list[DetectedObject]) -> Image.Image:
    """The item in a reference photo: the largest confident box that isn't a
    person, or the centre of the photo when the detector finds nothing."""
    candidates = [
        d for d in detections
        if d.name != "person" and d.bounding_box and d.bounding_box.width * d.bounding_box.height >= 0.01
    ]
    if candidates:
        best = max(candidates, key=lambda d: d.confidence * (d.bounding_box.width * d.bounding_box.height) ** 0.5)
        return crop(img, best.bounding_box)
    w, h = img.size
    return img.crop((int(w * 0.1), int(h * 0.1), int(w * 0.9), int(h * 0.9)))


def crop(img: Image.Image, box: BoundingBox | None, padding: float = CROP_PADDING) -> Image.Image:
    if box is None:
        return img
    w, h = img.size
    x0 = max(0.0, box.x - padding * box.width) * w
    y0 = max(0.0, box.y - padding * box.height) * h
    x1 = min(1.0, box.x + box.width * (1 + padding)) * w
    y1 = min(1.0, box.y + box.height * (1 + padding)) * h
    if x1 - x0 < 4 or y1 - y0 < 4:
        return img
    return img.crop((int(x0), int(y0), int(x1), int(y1)))


def _dedupe(detections: list[DetectedObject]) -> list[DetectedObject]:
    """After renaming, two boxes can name the same item on top of each other
    (e.g. "phone" and "tablet" boxes both recognized as the user's phone)."""
    kept: list[DetectedObject] = []
    for d in sorted(detections, key=lambda d: -d.confidence):
        if d.bounding_box and any(
            k.name == d.name and k.bounding_box and iou(k.bounding_box, d.bounding_box) > 0.5 for k in kept
        ):
            continue
        kept.append(d)
    return kept
