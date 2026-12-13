"""Wires settings -> repositories/storage -> services once per app instance.

If STORAGE_MODE=supabase is selected without credentials, the app still starts:
/api/health reports the problem and data endpoints return 503 with a clear
message instead of crashing at import time.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field

from app.core.config import Settings
from app.core.errors import ConfigurationError
from app.repositories import Repositories, build_repositories
from app.services.account_service import AccountService
from app.services.billing_service import BillingService
from app.services.bilt_service import BiltService, RestockService
from app.services.inventory_service import InventoryService
from app.services.llm_service import LLMService, build_llm_service
from app.services.memory_service import MemoryService
from app.services.item_recognizer import ItemRecognizer
from app.services.search_service import SearchService
from app.services.space.geometry_model import GeometryModel
from app.services.space.outlines import Outliner
from app.services.space.space_service import SCENE_CLASSES, SpaceService
from app.services.string_service import build_string_client
from app.services.suggestion_llm import build_suggestion_llm
from app.services.suggestion_service import SuggestionService
from app.services.storage_service import StorageService, build_storage_service
from app.services.text_matcher import TextMatcher
from app.services.vision_service import VisionService, build_vision_service
from app.services.watch_service import WatchService
from app.services.whop_client import WhopClient

logger = logging.getLogger(__name__)


@dataclass
class Container:
    settings: Settings
    vision: VisionService
    llm: LLMService
    repos: Repositories | None = None
    storage: StorageService | None = None
    memory: MemoryService | None = None
    search: SearchService | None = None
    recognizer: ItemRecognizer | None = None
    watch: WatchService | None = None
    space: SpaceService | None = None
    inventory: InventoryService | None = None
    matcher: TextMatcher | None = None
    billing: BillingService | None = None
    account: AccountService | None = None
    suggestions: SuggestionService | None = None
    bilt: BiltService | None = None
    restock: RestockService | None = None
    deleted_users: set[str] = field(default_factory=set)  # since this server started
    config_errors: list[str] = field(default_factory=list)

    def require_account(self) -> AccountService:
        if self.account is None:
            raise ConfigurationError("; ".join(self.config_errors) or "Storage is not configured.")
        return self.account

    def require_memory(self) -> MemoryService:
        if self.memory is None:
            raise ConfigurationError("; ".join(self.config_errors) or "Storage is not configured.")
        return self.memory

    def require_watch(self) -> WatchService:
        if self.watch is None:
            raise ConfigurationError("; ".join(self.config_errors) or "Storage is not configured.")
        return self.watch

    def require_billing(self) -> BillingService:
        if self.billing is None:
            raise ConfigurationError("; ".join(self.config_errors) or "Storage is not configured.")
        return self.billing

    def require_bilt(self) -> BiltService:
        if self.bilt is None:
            raise ConfigurationError("; ".join(self.config_errors) or "Storage is not configured.")
        return self.bilt

    def require_restock(self) -> RestockService:
        if self.restock is None:
            raise ConfigurationError("; ".join(self.config_errors) or "Storage is not configured.")
        return self.restock

    def require_space(self) -> SpaceService:
        if self.space is None:
            raise ConfigurationError("; ".join(self.config_errors) or "Storage is not configured.")
        return self.space

    def require_inventory(self) -> InventoryService:
        if self.inventory is None:
            raise ConfigurationError("; ".join(self.config_errors) or "Storage is not configured.")
        return self.inventory

    def require_suggestions(self) -> SuggestionService:
        if self.suggestions is None:
            raise ConfigurationError("; ".join(self.config_errors) or "Storage is not configured.")
        return self.suggestions

    def require_search(self) -> SearchService:
        if self.search is None:
            raise ConfigurationError("; ".join(self.config_errors) or "Storage is not configured.")
        return self.search


def build_container(settings: Settings) -> Container:
    container = Container(
        settings=settings,
        vision=build_vision_service(settings),
        llm=build_llm_service(settings),
    )
    try:
        container.repos = build_repositories(settings)
    except ConfigurationError as exc:
        container.config_errors.append(exc.message)
    try:
        container.storage = build_storage_service(settings)
    except ConfigurationError as exc:
        container.config_errors.append(exc.message)

    if settings.vision_mode == "yolo_world" and settings.semantic_search:
        container.matcher = TextMatcher()
    if container.repos and container.storage:
        container.memory = MemoryService(
            container.repos, container.storage, settings.vision_prompts, container.matcher
        )
        container.billing = BillingService(
            settings, container.repos, WhopClient(settings) if settings.whop_configured else None
        )
        container.bilt = BiltService(settings, container.repos, container.billing)
        container.restock = RestockService(settings, container.repos, container.bilt)
        container.watch = WatchService(settings, container.memory, container.vision)
        container.suggestions = SuggestionService(
            settings, container.repos, container.memory, build_suggestion_llm(settings), build_string_client(settings)
        )
        container.watch.billing = container.billing
        if settings.vision_mode == "yolo_world" and settings.item_recognition:
            container.recognizer = ItemRecognizer(container.repos, settings.vision_device)
            container.watch.recognizer = container.recognizer
        container.space = _build_space(settings, container)
        container.inventory = InventoryService(
            settings, container.repos, container.storage, container.watch, container.vision, container.recognizer
        )
        inventory = container.inventory
        container.space.list_shelves = lambda user_id: inventory.overview(user_id).shelves
        container.search = SearchService(container.memory, container.llm, container.watch)
        container.account = AccountService(
            settings, container.repos, container.storage, container.watch, container.space,
            container.inventory, container.recognizer, container.deleted_users,
        )  # fmt: skip
    else:
        logger.warning("Running without storage: %s", container.config_errors)
    return container


def _build_space(settings: Settings, container: Container) -> SpaceService:
    vision = model = outliner = None
    if settings.vision_mode == "yolo_world" and settings.space_3d:
        # Its own detector instance: a wider vocabulary (furniture) than Watch mode,
        # which must not start saving memories about chairs. Loaded on first use.
        classes = f"{settings.vision_classes},{SCENE_CLASSES}"
        vision = build_vision_service(settings.model_copy(update={"vision_classes": classes}))
        model = GeometryModel(settings.vision_models_dir, settings.vision_device)
        outliner = Outliner(settings.vision_models_dir, settings.vision_device) if settings.space_outlines else None
    return SpaceService(settings, container.watch, vision, model, container.recognizer, outliner,
                        container.repos.calibrations if container.repos else None)
