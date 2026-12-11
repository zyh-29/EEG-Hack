"""Optional Claude vision enrichment for stored changes.

YOLO-World decides *what* is in the frame and *where* (bounding boxes). When
Claude credentials are available, Claude rewrites the coarse position wording
("lower left of the frame") into natural language ("on the desk, left of the
laptop") and adds a one-line scene description. It runs in the background
after the frame is saved, so the camera loop never waits on it, and it only
describes objects the detector already found: it cannot add or remove objects.

Credentials (ENRICHMENT_MODE=auto turns this on when any is present):
  - ANTHROPIC_API_KEY in backend/.env or the environment, or
  - an `ant auth login` profile (Claude Console account; separate from a
    claude.ai / Claude Code subscription and billed per use).
"""

from __future__ import annotations

import asyncio
import base64
import io
import logging
import os
from pathlib import Path
from typing import Literal

import anthropic
from PIL import Image
from pydantic import BaseModel, Field

from app.core.config import Settings
from app.schemas.vision import DetectedObject

logger = logging.getLogger(__name__)

EnrichmentStatus = Literal["ready", "off", "error"]
MAX_IMAGE_SIDE = 1024  # keeps a frame around 1k input tokens

SYSTEM_PROMPT = """You describe where objects are in photos from a home camera, for a \
personal "where did I leave it" memory app.

You receive one photo and a numbered list of objects an object detector found, each \
with a bounding box in percent of the image (x, y = top-left corner). For each listed \
object, write where it is in plain, specific language a person would use to find it: \
the surface or furniture it is on or in, and nearby landmarks or objects. Keep each \
location under 15 words.

Only describe what you can see. If a listed object is not clearly visible inside its \
box, say "not clearly visible" for its location rather than guessing. Do not add \
objects that are not in the list. The scene description is one short sentence about \
the setting (room type, main furniture)."""


class ObjectPlacement(BaseModel):
    index: int = Field(description="The number of the object in the provided list")
    location: str = Field(description="Where the object is, in plain language")
    nearby_objects: list[str] = Field(description="Up to 3 nearby objects or landmarks")


class SceneEnrichment(BaseModel):
    scene_description: str
    objects: list[ObjectPlacement]


def _profile_exists() -> bool:
    config_dir = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "anthropic"
    return config_dir.is_dir() and any(config_dir.iterdir())


class EnrichmentService:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.model = settings.claude_model
        self.status: EnrichmentStatus = "off"
        self.reason = ""
        self._client: anthropic.AsyncAnthropic | None = None
        self._tasks: set[asyncio.Task[None]] = set()

        has_credentials = bool(
            settings.anthropic_api_key
            or os.environ.get("ANTHROPIC_API_KEY")
            or os.environ.get("ANTHROPIC_AUTH_TOKEN")
            or _profile_exists()
        )
        if settings.enrichment_mode == "off":
            self.reason = "ENRICHMENT_MODE=off"
        elif not has_credentials:
            self.reason = "no Claude credentials (set ANTHROPIC_API_KEY or run `ant auth login`)"
            if settings.enrichment_mode == "claude":
                self.status = "error"
        else:
            self._client = anthropic.AsyncAnthropic(
                api_key=settings.anthropic_api_key or None, timeout=60.0
            )
            self.status = "ready"
            self.reason = f"Claude ({self.model})"
        logger.info("Claude enrichment: %s (%s)", self.status, self.reason)

    @property
    def enabled(self) -> bool:
        return self.status == "ready" and self._client is not None

    async def describe(
        self, image: bytes, objects: list[DetectedObject], location_name: str | None
    ) -> SceneEnrichment | None:
        """One Claude call per stored change. Returns None on any failure."""
        if not self.enabled or not objects:
            return None
        assert self._client is not None
        listing = "\n".join(
            f"{i}. {o.name} (box: x={o.bounding_box.x:.0%}, y={o.bounding_box.y:.0%}, "
            f"w={o.bounding_box.width:.0%}, h={o.bounding_box.height:.0%})"
            if o.bounding_box
            else f"{i}. {o.name}"
            for i, o in enumerate(objects, start=1)
        )
        place = f'The user calls this camera location "{location_name}".\n' if location_name else ""
        try:
            response = await self._client.beta.messages.parse(
                model=self.model,
                max_tokens=4000,
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
                output_config={"effort": "low"},
                output_format=SceneEnrichment,
                system=SYSTEM_PROMPT,
                messages=[
                    {
                        "role": "user",
                        "content": [
                            {
                                "type": "image",
                                "source": {
                                    "type": "base64",
                                    "media_type": "image/jpeg",
                                    "data": await asyncio.to_thread(_to_jpeg_b64, image),
                                },
                            },
                            {"type": "text", "text": f"{place}Detected objects:\n{listing}"},
                        ],
                    }
                ],
            )
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as exc:
            self.status, self.reason = "error", f"Claude credentials rejected: {exc.message}"
            logger.error("Disabling enrichment: %s", self.reason)
            return None
        except anthropic.RateLimitError:
            logger.warning("Claude rate limited; skipping enrichment for this frame")
            return None
        except anthropic.APIStatusError as exc:
            logger.warning("Claude API error %s: %s", exc.status_code, exc.message)
            return None
        except anthropic.APIConnectionError as exc:
            logger.warning("Could not reach Claude API: %s", exc)
            return None

        if response.stop_reason == "refusal" or response.parsed_output is None:
            logger.info("Claude returned no enrichment (stop_reason=%s)", response.stop_reason)
            return None
        return response.parsed_output

    def schedule(self, coro: asyncio.Future[None] | asyncio.Task[None] | object) -> None:
        """Run a coroutine in the background, keeping a reference so it isn't GC'd."""
        task = asyncio.ensure_future(coro)  # type: ignore[arg-type]
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def aclose(self) -> None:
        for task in list(self._tasks):
            task.cancel()
        if self._client is not None:
            await self._client.close()


def _to_jpeg_b64(image: bytes) -> str:
    with Image.open(io.BytesIO(image)) as img:
        rgb = img.convert("RGB")
    rgb.thumbnail((MAX_IMAGE_SIDE, MAX_IMAGE_SIDE))
    buf = io.BytesIO()
    rgb.save(buf, format="JPEG", quality=85)
    return base64.standard_b64encode(buf.getvalue()).decode("ascii")
