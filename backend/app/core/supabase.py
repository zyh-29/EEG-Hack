"""Supabase client factory (server-side only, uses the service role key)."""

from __future__ import annotations

import logging
from functools import lru_cache

from supabase import Client, create_client

from app.core.errors import ConfigurationError

logger = logging.getLogger(__name__)


@lru_cache(maxsize=4)
def _create(url: str, key: str) -> Client:
    logger.info("Creating Supabase client for %s", url)
    return create_client(url, key)


def get_supabase_client(url: str, service_role_key: str) -> Client:
    """Return a cached Supabase client or raise a clear configuration error."""
    if not url or not service_role_key:
        raise ConfigurationError(
            "STORAGE_MODE=supabase but SUPABASE_URL and/or SUPABASE_SERVICE_ROLE_KEY "
            "are not set. Add them to backend/.env or switch to STORAGE_MODE=local."
        )
    try:
        return _create(url, service_role_key)
    except Exception as exc:  # supabase raises generic errors for bad URLs/keys
        raise ConfigurationError(f"Could not create Supabase client: {exc}") from exc
