"""Vision service interface + mock implementation.

To add a real provider in Phase 2 (e.g. YOLO + a multimodal LLM):
  1. Subclass VisionService and implement detect_objects / describe_scene.
  2. Add a new VISION_MODE literal in core/config.py.
  3. Return it from build_vision_service().
Nothing else in the application needs to change.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from abc import ABC, abstractmethod

from app.core.config import Settings
from app.schemas.observations import BoundingBox
from app.schemas.vision import DetectedObject, SpatialRelationship, VisionResult
from app.utils.spatial import describe_position, nearest


# Detected for context (e.g. occlusion handling) but never stored as objects.
IGNORED_CLASSES = {"person"}
# Worn items: never left sharp inside a blurred person.
WEARABLE_ITEMS = {"glasses", "sunglasses", "watch", "headphones", "airpods"}
# Blurring needs less certainty than counting someone as present: blurring a coat
# by mistake costs little, showing a half-hidden person does.
BLUR_CONFIDENCE = 0.2


# Async hook that may rename detections (see ItemRecognizer.refine).
Refine = Callable[[bytes, list[DetectedObject]], Awaitable[list[DetectedObject]]]

class VisionService(ABC):
    name: str = "base"
    status: str = "ready"  # not_loaded | loading | ready | error
    error: str | None = None
    report_confidence: float = 0.0
    class_thresholds: dict[str, float] = {}
    person_confidence: float = 0.3

    def add_classes(self, names: list[str]) -> list[str]:
        """Extend the detector vocabulary (open-vocabulary detectors only)."""
        return []

    def sharp_boxes(self, objects: list[DetectedObject]) -> list:
        """Item boxes to keep un-blurred when blurring people: only items we are
        confident about, and never things worn on the face/body (a sharp
        "glasses" box would reveal the eyes)."""
        return [
            o.bounding_box
            for o in objects
            if o.bounding_box
            and not any(w in o.name for w in WEARABLE_ITEMS)  # "my glasses" too
            and o.confidence >= self.min_confidence(o.name)
        ]

    def people(self, detections: list[DetectedObject]) -> list[DetectedObject]:
        """Confident person detections (never stored as objects)."""
        return [
            d for d in detections
            if d.name in IGNORED_CLASSES and d.bounding_box and d.confidence >= self.person_confidence
        ]

    def blur_boxes(self, detections: list[DetectedObject]) -> list:
        """Where to blur: everyone, including people only partly visible."""
        least = min(BLUR_CONFIDENCE, self.person_confidence)
        return [
            d.bounding_box
            for d in detections
            if d.name in IGNORED_CLASSES and d.bounding_box and d.confidence >= least
        ]

    def min_confidence(self, name: str) -> float:
        """Confidence needed before a detection of `name` is reported/stored."""
        return self.class_thresholds.get(name, self.report_confidence)

    def load(self) -> None:
        """Load model weights ahead of the first request (no-op for mocks)."""

    @abstractmethod
    async def detect_objects(self, image: bytes) -> list[DetectedObject]: ...

    @abstractmethod
    async def describe_scene(self, image: bytes) -> str | None: ...

    async def extract_spatial_relationships(
        self, objects: list[DetectedObject]
    ) -> list[SpatialRelationship]:
        """Purely geometric relationships derived from bounding boxes."""
        boxed = [o for o in objects if o.bounding_box]
        relations: list[SpatialRelationship] = []
        for i, a in enumerate(boxed):
            for b in boxed[i + 1 :]:
                relation = _relation(a.bounding_box, b.bounding_box)  # type: ignore[arg-type]
                if relation:
                    relations.append(SpatialRelationship(subject=a.name, relation=relation, target=b.name))
        return relations

    async def analyze_frame(
        self, image: bytes, *, include_demo: bool = False, refine: Refine | None = None
    ) -> VisionResult:
        """Detect, drop people and low-confidence hits, and add coarse location wording.

        `refine` (e.g. the user's item recognizer) may rename detections before
        the confidence filter, so a recognized item isn't dropped as "weak"."""
        detections = await self.detect_objects(image)
        if refine is not None:
            detections = await refine(image, detections)
        objects = annotate_locations(
            [
                d
                for d in detections
                if d.name not in IGNORED_CLASSES and d.confidence >= self.min_confidence(d.name)
            ]
        )
        return VisionResult(
            people=self.blur_boxes(detections),
            provider=self.name,
            analyzed=True,
            scene_description=await self.describe_scene(image),
            objects=objects,
            relationships=await self.extract_spatial_relationships(objects),
            note=f"Analyzed by {self.name}: {len(objects)} object(s) detected.",
        )


class MockVisionService(VisionService):
    """Does NOT analyze images.

    By default it returns no detections, so nothing is ever claimed about a real
    photo. With include_demo=True it returns fixed demo detections that are
    stored with source="mock_demo" and shown as demo data in the UI.
    """

    name = "mock"

    async def detect_objects(self, image: bytes) -> list[DetectedObject]:
        return []

    async def describe_scene(self, image: bytes) -> str | None:
        return None

    async def analyze_frame(
        self, image: bytes, *, include_demo: bool = False, refine: Refine | None = None
    ) -> VisionResult:
        if not include_demo:
            return VisionResult(
                provider=self.name,
                analyzed=False,
                note="Mock vision mode: the image was stored but not analyzed by any AI model.",
            )
        objects = demo_detections()
        relationships = await self.extract_spatial_relationships(objects)
        return VisionResult(
            provider=self.name,
            analyzed=False,
            is_demo=True,
            scene_description="[Demo] A desk with a few personal items (canned mock data).",
            objects=objects,
            relationships=relationships,
            note="Mock vision mode: demo detections are canned sample data, not analysis of this image.",
        )


def demo_detections() -> list[DetectedObject]:
    return [
        DetectedObject(
            name="wallet",
            category="personal_item",
            color="black",
            description="[Demo] Black leather wallet",
            location="On the left side of the desk",
            nearby_objects=["laptop"],
            confidence=0.94,
            bounding_box=BoundingBox(x=0.12, y=0.55, width=0.18, height=0.16),
            source="mock_demo",
        ),
        DetectedObject(
            name="laptop",
            category="electronics",
            color="silver",
            description="[Demo] Silver laptop",
            location="Center of the desk",
            nearby_objects=["wallet", "mug"],
            confidence=0.97,
            bounding_box=BoundingBox(x=0.35, y=0.3, width=0.35, height=0.35),
            source="mock_demo",
        ),
        DetectedObject(
            name="mug",
            category="kitchenware",
            color="white",
            description="[Demo] White ceramic mug",
            location="Right side of the desk",
            nearby_objects=["laptop"],
            confidence=0.88,
            bounding_box=BoundingBox(x=0.76, y=0.48, width=0.1, height=0.16),
            source="mock_demo",
        ),
    ]


def _relation(a: BoundingBox, b: BoundingBox) -> str | None:
    acx, acy = a.x + a.width / 2, a.y + a.height / 2
    bcx, bcy = b.x + b.width / 2, b.y + b.height / 2
    dx, dy = bcx - acx, bcy - acy
    if (dx**2 + dy**2) ** 0.5 > 0.5:
        return None
    if abs(dx) >= abs(dy):
        return "left_of" if dx > 0 else "right_of"
    return "above" if dy > 0 else "below"


def annotate_locations(objects: list[DetectedObject]) -> list[DetectedObject]:
    """Fill location / nearby_objects from bounding boxes when a provider left them empty."""
    boxed = [(o.name, o.bounding_box) for o in objects if o.bounding_box]
    out = []
    for obj in objects:
        update: dict[str, object] = {}
        if obj.bounding_box and not obj.location:
            update["location"] = describe_position(obj.bounding_box)
        if obj.bounding_box and not obj.nearby_objects:
            update["nearby_objects"] = nearest(obj.name, obj.bounding_box, boxed)
        out.append(obj.model_copy(update=update) if update else obj)
    return out


def build_vision_service(settings: Settings) -> VisionService:
    if settings.vision_mode == "mock":
        return MockVisionService()
    if settings.vision_mode == "yolo_world":
        from app.services.yolo_world_service import YoloWorldVisionService

        service = YoloWorldVisionService(settings)
        service.report_confidence = settings.vision_confidence
        service.class_thresholds = settings.vision_thresholds
        service.person_confidence = settings.person_confidence
        return service
    raise ValueError(f"Unsupported VISION_MODE: {settings.vision_mode}")
