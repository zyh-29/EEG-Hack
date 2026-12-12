"""Deleting an account: everything Recall stored for the user, then the login itself."""

from __future__ import annotations

import asyncio
import logging

import httpx

from app.core.config import Settings
from app.core.errors import ConfigurationError, RecallError
from app.repositories import Repositories
from app.services.inventory_service import InventoryService
from app.services.item_recognizer import ItemRecognizer
from app.services.space.space_service import SpaceService
from app.services.storage_service import StorageService
from app.services.watch_service import WatchService

logger = logging.getLogger(__name__)


class AccountDeletionError(RecallError):
    status_code = 502
    code = "account_deletion_failed"


class AccountService:
    def __init__(
        self,
        settings: Settings,
        repos: Repositories,
        storage: StorageService,
        watch: WatchService,
        space: SpaceService,
        inventory: InventoryService,
        recognizer: ItemRecognizer | None,
        deleted_users: set[str],
        transport: httpx.AsyncBaseTransport | None = None,  # tests inject httpx.MockTransport
    ) -> None:
        self.settings = settings
        self.repos = repos
        self.storage = storage
        self.watch = watch
        self.space = space
        self.inventory = inventory
        self.recognizer = recognizer
        self.deleted_users = deleted_users
        self.transport = transport

    async def delete(self, user_id: str) -> None:
        """Permanent. The login goes last: if a step fails, the user can still sign
        in and try again, and no data is left without an owner."""
        if self.settings.dev_auth_enabled:
            raise ConfigurationError("There is no account to delete: login is off on this server.")
        if not self.settings.supabase_configured:
            raise ConfigurationError("Deleting accounts needs SUPABASE_SECRET_KEY in backend/.env.")
        self.deleted_users.add(user_id)  # the user's cameras can't add anything from here on
        try:
            await self.watch.forget_user(user_id)
            self.space.forget_user(user_id)
            await asyncio.to_thread(self.storage.delete_user, user_id)
            await asyncio.to_thread(self.repos.delete_user, user_id)
            self.inventory.forget_user(user_id)
            if self.recognizer:
                self.recognizer.invalidate(user_id)
            await self._delete_login(user_id)
        except BaseException:
            self.deleted_users.discard(user_id)
            raise
        logger.info("Account %s deleted", user_id)

    async def _delete_login(self, user_id: str) -> None:
        key = self.settings.supabase_service_role_key
        try:
            async with httpx.AsyncClient(timeout=15, transport=self.transport) as client:
                res = await client.delete(
                    f"{self.settings.supabase_url}/auth/v1/admin/users/{user_id}",
                    headers={"apikey": key, "Authorization": f"Bearer {key}"},
                )
        except httpx.HTTPError as exc:
            raise AccountDeletionError("Couldn’t reach the sign-in service. Try again.") from exc
        if res.status_code >= 400 and res.status_code != 404:  # 404: already gone
            logger.error("Supabase refused to delete %s: %s %s", user_id, res.status_code, res.text[:300])
            raise AccountDeletionError("The sign-in service couldn’t delete the account. Try again.")
