"""Builds the repository set for the configured STORAGE_MODE."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from app.core.config import Settings
from app.core.supabase import get_supabase_client
from app.repositories.alert_rule_repository import (
    SQLiteAlertRuleRepository,
    SupabaseAlertRuleRepository,
)
from app.repositories.base import (
    AlertRuleRepository,
    FrameRepository,
    InventoryRepository,
    ObjectRepository,
    ObservationRepository,
    ItemSampleRepository,
    SearchHistoryRepository,
)
from app.repositories.billing_repository import (
    BillingRepository,
    SQLiteBillingRepository,
    SupabaseBillingRepository,
)
from app.repositories.frame_repository import SQLiteFrameRepository, SupabaseFrameRepository
from app.repositories.inventory_repository import SQLiteInventoryRepository, SupabaseInventoryRepository
from app.repositories.item_sample_repository import (
    SQLiteItemSampleRepository,
    SupabaseItemSampleRepository,
)
from app.repositories.object_repository import SQLiteObjectRepository, SupabaseObjectRepository
from app.repositories.observation_repository import (
    SQLiteObservationRepository,
    SupabaseObservationRepository,
)
from app.repositories.suggestion_repository import (
    SQLiteSuggestionRepository,
    SupabaseSuggestionRepository,
    SuggestionRepository,
)
from app.repositories.search_history_repository import (
    SQLiteSearchHistoryRepository,
    SupabaseSearchHistoryRepository,
)
from app.repositories.calibration_repository import CalibrationRepository
from app.repositories.sqlite import LocalDatabase
from app.repositories.supabase_base import SupabaseTable

# Every table with a user_id. Children first, so each delete is valid on its own.
USER_TABLES = (
    "suggestion_ranks", "suggestion_runs", "stock_events", "shelves", "observations", "frames", "objects", "search_history",
    "item_samples", "alert_rules", "watchlist", "question_usage", "whop_memberships", "account_trials",
    "camera_calibrations", "camera_drafts", "camera_landmarks",
)  # fmt: skip


@dataclass
class Repositories:
    objects: ObjectRepository
    frames: FrameRepository
    observations: ObservationRepository
    searches: SearchHistoryRepository
    items: ItemSampleRepository
    alerts: AlertRuleRepository
    billing: BillingRepository
    inventory: InventoryRepository
    ping: Callable[[], None]
    calibrations: CalibrationRepository
    delete_user: Callable[[str], None]  # every row of a user, in all tables
    suggestions: SuggestionRepository | None = None


def build_repositories(settings: Settings) -> Repositories:
    if settings.storage_mode == "local":
        db = LocalDatabase(settings.local_data_dir / "recall.db")

        def delete_local(user_id: str) -> None:
            with db.connect() as conn:  # single transaction
                for table in USER_TABLES:
                    conn.execute(f"DELETE FROM {table} WHERE user_id = ?", (user_id,))

        return Repositories(
            objects=SQLiteObjectRepository(db),
            frames=SQLiteFrameRepository(db),
            observations=SQLiteObservationRepository(db),
            searches=SQLiteSearchHistoryRepository(db),
            items=SQLiteItemSampleRepository(db),
            alerts=SQLiteAlertRuleRepository(db),
            billing=SQLiteBillingRepository(db),
            inventory=SQLiteInventoryRepository(db),
            ping=db.ping,
            calibrations=CalibrationRepository(db=db),
            delete_user=delete_local,
            suggestions=SQLiteSuggestionRepository(db),
        )

    client = get_supabase_client(settings.supabase_url, settings.supabase_service_role_key)

    def ping() -> None:
        client.table("objects").select("id").limit(1).execute()

    def delete_user(user_id: str) -> None:
        for name in USER_TABLES:
            table = SupabaseTable(client, name)
            table.run(table.table().delete().eq("user_id", user_id))

    return Repositories(
        objects=SupabaseObjectRepository(client),
        frames=SupabaseFrameRepository(client),
        observations=SupabaseObservationRepository(client),
        searches=SupabaseSearchHistoryRepository(client),
        items=SupabaseItemSampleRepository(client),
        alerts=SupabaseAlertRuleRepository(client),
        billing=SupabaseBillingRepository(client),
        inventory=SupabaseInventoryRepository(client),
        ping=ping,
        calibrations=CalibrationRepository(client=client),
        delete_user=delete_user,
        suggestions=SupabaseSuggestionRepository(client),
    )
