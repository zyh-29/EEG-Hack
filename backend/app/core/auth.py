"""Request user resolution.

There is no login system yet. In development/test the backend uses a fixed
DEV_USER_ID. In production this dependency always rejects requests until real
Supabase Auth (JWT verification) is implemented, so the dev user can never be
enabled by accident on a public deployment.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import Request

from app.core.config import Settings
from app.core.errors import AuthenticationError


def get_current_user_id(request: Request) -> UUID:
    settings: Settings = request.app.state.settings
    if settings.dev_auth_enabled:
        return settings.dev_user_id
    # Phase 2: verify a Supabase JWT from the Authorization header here.
    raise AuthenticationError(
        "Authentication is not configured. The development user is disabled when "
        f"APP_ENV={settings.app_env}. Set APP_ENV=development in backend/.env for local use."
    )
