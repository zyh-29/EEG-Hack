"""Business logic for frames, objects and observations.

This layer is synchronous (repositories do blocking I/O); async callers use
asyncio.to_thread. It never talks to HTTP or AI providers directly.
"""

from __future__ import annotations

import logging
import re
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from app.core.errors import NotFoundError
from app.repositories import Repositories
from app.repositories.base import Row, to_iso, utc_now_iso
from app.schemas.objects import ObjectHistory, ObjectList, ObjectOut
from app.schemas.observations import FrameOut, MemoryPage, MemorySource, ObservationOut
from app.schemas.vision import DetectedObject
from app.services.storage_service import StorageService, build_frame_path
from app.services.text_matcher import TextMatcher
from app.utils.image_processing import ValidatedImage

logger = logging.getLogger(__name__)


@dataclass
class ObjectMatch:
    object: Row
    score: float
    semantic: bool = False  # matched by meaning (CLIP), not by the words themselves


# Words in detector prompts too generic to identify an item on their own.
GENERIC_ALIAS_WORDS = {
    "case", "wireless", "leather", "computer", "cell", "power", "coffee", "usb", "car",
    # colours / descriptors from prompts like "white airpods case"
    "white", "black", "silver", "grey", "gray", "blue", "red", "green", "pink", "brown",
    "small", "large", "big", "plastic", "metal",
}


class MemoryService:
    def __init__(
        self,
        repos: Repositories,
        storage: StorageService,
        aliases: dict[str, list[str]] | None = None,
        matcher: TextMatcher | None = None,
    ) -> None:
        self.repos = repos
        self.storage = storage
        self.matcher = matcher
        # item name -> extra words that mean it, from the detector prompts
        # ("airpods" -> earbud, earphone...). Generic words don't count.
        self.alias_tokens: dict[str, set[str]] = {}
        for name, prompts in (aliases or {}).items():
            own = {_singular(t) for t in _tokens(name)}
            words = {_singular(t) for p in prompts for t in _tokens(p)}
            self.alias_tokens[name] = words - own - GENERIC_ALIAS_WORDS

    # --- capture --------------------------------------------------------
    def create_frame(
        self,
        user_id: str,
        image: ValidatedImage,
        captured_at: datetime,
        location_name: str | None,
        metadata: dict[str, Any],
    ) -> Row:
        """Upload the image, then insert the frame row. Removes the file if the insert fails."""
        frame_id = str(uuid.uuid4())
        path = build_frame_path(user_id, frame_id, captured_at, image.extension)
        self.storage.upload(path, image.data, image.content_type)
        row: Row = {
            "id": frame_id,
            "user_id": user_id,
            "storage_path": path,
            "captured_at": to_iso(captured_at),
            "location_name": location_name,
            "width": image.width,
            "height": image.height,
            "processing_status": "processing",
            "metadata": metadata,
            "created_at": utc_now_iso(),
        }
        try:
            return self.repos.frames.create(row)
        except Exception:
            logger.exception("Frame insert failed; removing uploaded image %s", path)
            self._safe_delete_file(path)
            raise

    def save_observations(
        self, user_id: str, frame: Row, detections: list[DetectedObject]
    ) -> list[Row]:
        """Append one observation per detection. Existing observations are never modified."""
        rows: list[Row] = []
        for det in detections:
            obj = self._get_or_create_object(user_id, det)
            rows.append(
                {
                    "id": str(uuid.uuid4()),
                    "user_id": user_id,
                    "object_id": obj["id"],
                    "frame_id": frame["id"],
                    "location_description": det.location or frame.get("location_name"),
                    "nearby_objects": det.nearby_objects,
                    "bounding_box": det.bounding_box.model_dump() if det.bounding_box else None,
                    "confidence": det.confidence,
                    "source": det.source,
                    "observed_at": frame["captured_at"],
                    "created_at": utc_now_iso(),
                }
            )
        created = self.repos.observations.create_many(rows)
        for object_id in {r["object_id"] for r in rows}:
            self.repos.objects.touch(user_id, object_id)
        return created

    def mark_frame(self, user_id: str, frame_id: str, status: str) -> None:
        self.repos.frames.update_status(user_id, frame_id, status)

    def discard_frame(self, user_id: str, frame: Row) -> None:
        """Best-effort rollback after a failed capture."""
        try:
            self.repos.frames.delete(user_id, frame["id"])
            self.repos.objects.delete_orphans(user_id)
        except Exception:
            logger.exception("Rollback of frame %s failed", frame["id"])
        self._safe_delete_file(frame["storage_path"])

    def _get_or_create_object(self, user_id: str, det: DetectedObject) -> Row:
        name = " ".join(det.name.split())
        existing = self.repos.objects.find_by_name(user_id, name)
        if existing:
            return existing
        now = utc_now_iso()
        return self.repos.objects.create(
            {
                "id": str(uuid.uuid4()),
                "user_id": user_id,
                "name": name,
                "category": det.category,
                "color": det.color,
                "description": det.description,
                "metadata": {"first_source": det.source},
                "created_at": now,
                "updated_at": now,
            }
        )

    # --- memories (frames) ----------------------------------------------
    def get_recent_memories(
        self, user_id: str, limit: int, offset: int, device: str | None = None, object_id: str | None = None
    ) -> MemoryPage:
        frames = self.repos.frames.list(user_id, limit, offset, device, object_id)
        total = self.repos.frames.count(user_id, device, object_id)
        return MemoryPage(
            items=self._frames_out(user_id, frames), total=total, limit=limit, offset=offset
        )

    def memory_sources(self, user_id: str) -> list[MemorySource]:
        return [
            MemorySource(
                device_id=r["device_id"],
                name=r.get("camera_name"),
                frames=int(r["frames"]),
                last_captured_at=r.get("last_captured_at"),
            )
            for r in self.repos.frames.sources(user_id)
        ]

    def get_memory(self, user_id: str, frame_id: str) -> FrameOut:
        frame = self.repos.frames.get(user_id, frame_id)
        if not frame:
            raise NotFoundError("Memory not found.")
        return self._frames_out(user_id, [frame])[0]

    def get_frame_image(self, user_id: str, frame_id: str) -> tuple[bytes, str]:
        frame = self.repos.frames.get(user_id, frame_id)
        if not frame:
            raise NotFoundError("Memory not found.")
        ext = frame["storage_path"].rsplit(".", 1)[-1].lower()
        content_type = {"jpg": "image/jpeg", "png": "image/png", "webp": "image/webp"}.get(
            ext, "application/octet-stream"
        )
        return self.storage.download(frame["storage_path"]), content_type

    def delete_memory(self, user_id: str, frame_id: str) -> None:
        frame = self.repos.frames.get(user_id, frame_id)
        if not frame:
            raise NotFoundError("Memory not found.")
        # DB first (observations cascade), then the file. A leftover file is
        # harmless; a DB row pointing at a missing file is not.
        self.repos.frames.delete(user_id, frame_id)
        self.repos.objects.delete_orphans(user_id)
        self._safe_delete_file(frame["storage_path"])

    def prune_watch_frames(self, user_id: str, older_than: datetime) -> int:
        """Delete automatic (Watch-mode) frames captured before `older_than`.

        Never deletes manual captures, or any frame holding the most recent
        sighting of an item (so "where is my X" keeps its answer)."""
        protected = {row["frame_id"] for row, _ in self.repos.observations.summaries(user_id).values()}
        cutoff = older_than if older_than.tzinfo else older_than.replace(tzinfo=UTC)
        doomed: list[str] = []
        offset = 0
        while batch := self.repos.frames.list(user_id, 200, offset):
            offset += len(batch)
            for f in batch:
                captured = f["captured_at"]
                if isinstance(captured, str):  # SQLite "...Z" or Postgres "+00:00"
                    captured = datetime.fromisoformat(captured)
                if captured.tzinfo is None:
                    captured = captured.replace(tzinfo=UTC)
                if (
                    captured < cutoff
                    and "trigger" in (f.get("metadata") or {})
                    and f["id"] not in protected
                ):
                    doomed.append(f["id"])
        for frame_id in doomed:
            try:
                self.delete_memory(user_id, frame_id)
            except NotFoundError:
                pass
        return len(doomed)

    def relabel_observation(self, user_id: str, observation_id: str, name: str) -> Row:
        """The user says this sighting is `name` (correcting the detector)."""
        obs = self.repos.observations.get(user_id, observation_id)
        if not obs:
            raise NotFoundError("Observation not found.")
        target = self._get_or_create_object(
            user_id, DetectedObject(name=name, confidence=1.0, source="manual")
        )
        if target["id"] != obs["object_id"]:
            self.repos.observations.set_object(user_id, observation_id, target["id"])
            self.repos.objects.touch(user_id, target["id"])
            self.repos.objects.delete_orphans(user_id)
        self.repos.observations.confirm(user_id, observation_id)  # the user said what it is
        return obs

    def confirm_observation(self, user_id: str, observation_id: str) -> None:
        """The user says the detector was right about this sighting."""
        self._require_observation(user_id, observation_id)
        self.repos.observations.confirm(user_id, observation_id)

    def remove_observation(self, user_id: str, observation_id: str) -> None:
        """The user says this sighting is wrong. The picture is kept."""
        self._require_observation(user_id, observation_id)
        self.repos.observations.delete(user_id, observation_id)
        self.repos.objects.delete_orphans(user_id)

    def _require_observation(self, user_id: str, observation_id: str) -> None:
        if not self.repos.observations.get(user_id, observation_id):
            raise NotFoundError("Sighting not found.")

    # --- objects --------------------------------------------------------
    def list_objects(self, user_id: str) -> ObjectList:
        objects = self.repos.objects.list(user_id)
        summaries = self.repos.observations.summaries(user_id)
        latest_rows = [s[0] for s in summaries.values()]
        latest_out = {o.object_id: o for o in self._observations_out(user_id, latest_rows)}
        items = [
            self._object_out(
                obj,
                count=summaries.get(obj["id"], ({}, 0))[1],
                latest=latest_out.get(uuid.UUID(obj["id"])),
            )
            for obj in objects
        ]
        items.sort(
            key=lambda o: o.latest_observation.observed_at if o.latest_observation else o.updated_at,
            reverse=True,
        )
        return ObjectList(items=items, total=len(items))

    def get_object(self, user_id: str, object_id: str) -> ObjectOut:
        return self.get_object_history(user_id, object_id).object

    def get_object_history(self, user_id: str, object_id: str) -> ObjectHistory:
        obj = self.repos.objects.get(user_id, object_id)
        if not obj:
            raise NotFoundError("Object not found.")
        history = self._observations_out(
            user_id, self.repos.observations.list_for_object(user_id, object_id)
        )
        latest = history[-1] if history else None
        return ObjectHistory(
            object=self._object_out(obj, count=len(history), latest=latest), observations=history
        )

    def find_matching_objects(
        self, user_id: str, keywords: list[str], semantic: bool = True
    ) -> list[ObjectMatch]:
        """Score objects against the query words.

        1. exact: object name (strong), detector aliases, category/description (weak)
        2. fallback when nothing matched: CLIP meaning match ("spectacles" -> glasses)
        """
        terms = {_singular(k) for k in keywords if k}
        if not terms:
            return []
        objects = self.repos.objects.list(user_id)
        matches = self._keyword_matches(objects, keywords, terms)
        if matches or self.matcher is None or not semantic:
            return matches

        by_name: dict[str, list[Row]] = {}
        for obj in objects:
            by_name.setdefault(obj["name"].lower(), []).append(obj)
        if not by_name:
            return []
        phrases = list(dict.fromkeys([*keywords, " ".join(keywords)]))
        vocabulary = [*self.alias_tokens.keys(), *by_name.keys()]
        for name, similarity in self.matcher.match(phrases, vocabulary):
            for obj in by_name.get(name, []):
                matches.append(ObjectMatch(obj, round(similarity * 2, 3), semantic=True))
        matches.sort(key=lambda m: m.score, reverse=True)
        return matches

    def _keyword_matches(
        self, objects: list[Row], keywords: list[str], terms: set[str]
    ) -> list[ObjectMatch]:
        phrase = " ".join(keywords)
        matches: list[ObjectMatch] = []
        for obj in objects:
            name = obj["name"].lower()
            name_tokens = {_singular(t) for t in _tokens(name)}
            other_tokens = {
                _singular(t)
                for field in ("category", "color", "description")
                for t in _tokens((obj.get(field) or "").lower().replace("_", " "))
            }
            score = 0.0
            if f" {name} " in f" {phrase} ":
                score += 3
            score += 2 * len(terms & name_tokens)
            score += 1.5 * len((terms - name_tokens) & self.alias_tokens.get(name, set()))
            score += 0.5 * len(terms & other_tokens)
            if name_tokens and name_tokens <= terms:
                score += 1  # every word of the object name appears in the query
            if score >= 1:
                matches.append(ObjectMatch(obj, score))
        matches.sort(key=lambda m: m.score, reverse=True)
        return matches

    def stats(self, user_id: str) -> dict[str, int]:
        return {
            "objects": self.repos.objects.count(user_id),
            "frames": self.repos.frames.count(user_id),
        }

    # --- mapping helpers --------------------------------------------------
    def _frames_out(self, user_id: str, frames: list[Row]) -> list[FrameOut]:
        if not frames:
            return []
        urls = self.storage.image_urls(frames)
        observations = self.repos.observations.list_for_frames(user_id, [f["id"] for f in frames])
        by_frame: dict[str, list[ObservationOut]] = {}
        for obs in observations:
            by_frame.setdefault(obs["frame_id"], []).append(
                _observation(obs, urls.get(obs["frame_id"]))
            )
        return [
            FrameOut(
                id=f["id"],
                captured_at=f["captured_at"],
                location_name=f.get("location_name"),
                width=f["width"],
                height=f["height"],
                processing_status=f["processing_status"],
                metadata=f.get("metadata") or {},
                created_at=f["created_at"],
                image_url=urls.get(f["id"]),
                observations=by_frame.get(f["id"], []),
            )
            for f in frames
        ]

    def _observations_out(self, user_id: str, rows: list[Row]) -> list[ObservationOut]:
        frames = self.repos.frames.get_many(user_id, sorted({r["frame_id"] for r in rows}))
        urls = self.storage.image_urls(list(frames.values()))
        return [_observation(r, urls.get(r["frame_id"])) for r in rows]

    @staticmethod
    def _object_out(obj: Row, count: int, latest: ObservationOut | None) -> ObjectOut:
        return ObjectOut(
            id=obj["id"],
            name=obj["name"],
            category=obj.get("category"),
            color=obj.get("color"),
            description=obj.get("description"),
            metadata=obj.get("metadata") or {},
            created_at=obj["created_at"],
            updated_at=obj["updated_at"],
            observation_count=count,
            latest_observation=latest,
        )

    def _safe_delete_file(self, path: str) -> None:
        try:
            self.storage.delete(path)
        except Exception:
            logger.exception("Could not delete stored image %s", path)


def _observation(row: Row, image_url: str | None) -> ObservationOut:
    return ObservationOut(
        id=row["id"],
        object_id=row["object_id"],
        object_name=row.get("object_name"),
        frame_id=row["frame_id"],
        location_description=row.get("location_description"),
        nearby_objects=row.get("nearby_objects") or [],
        bounding_box=row.get("bounding_box"),
        confidence=row["confidence"],
        source=row.get("source") or "manual",
        observed_at=row["observed_at"],
        created_at=row["created_at"],
        image_url=image_url,
    )


def _tokens(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text)


def _singular(word: str) -> str:
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 3 and word.endswith("es") and word[-3] in "sxz":
        return word[:-2]
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word
