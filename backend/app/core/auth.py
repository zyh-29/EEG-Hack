"""Request user resolution.

* development/test: the fixed DEV_USER_ID (no login), unless LOGIN_REQUIRED=true.
* production, or LOGIN_REQUIRED=true: a Supabase Auth access token is required. It is verified with the
  project's public signing keys (JWKS, ES256/RS256), so no secret is needed:
  signature, expiry, audience ("authenticated") and issuer must all match.
  The token comes from `Authorization: Bearer …`, or, for GET requests only,
  an `access_token` query parameter (needed by <img> tags: frames, the live
  stream). Without Supabase configured, production rejects every request, so
  the dev user can never be enabled by accident on a public deployment.
"""

from __future__ import annotations

import threading
from uuid import UUID

import jwt
from fastapi import Request

from app.core.config import Settings
from app.core.errors import AuthenticationError

ALGORITHMS = ["ES256", "RS256"]
AUDIENCE = "authenticated"

_jwks: dict[str, jwt.PyJWKClient] = {}
_jwks_lock = threading.Lock()


def _jwks_client(settings: Settings) -> jwt.PyJWKClient:
    url = f"{settings.supabase_url}/auth/v1/.well-known/jwks.json"
    with _jwks_lock:
        if url not in _jwks:
            _jwks[url] = jwt.PyJWKClient(url, cache_keys=True, lifespan=3600, timeout=10)
        return _jwks[url]


def _token(request: Request) -> str | None:
    header = request.headers.get("authorization", "")
    scheme, _, value = header.partition(" ")
    if scheme.lower() == "bearer" and value.strip():
        return value.strip()
    if request.method in ("GET", "HEAD"):
        return request.query_params.get("access_token") or None
    return None


def verify_token(token: str, settings: Settings) -> UUID:
    try:
        key = _jwks_client(settings).get_signing_key_from_jwt(token).key
        claims = jwt.decode(
            token,
            key,
            algorithms=ALGORITHMS,
            audience=AUDIENCE,
            issuer=f"{settings.supabase_url}/auth/v1",
            options={"require": ["exp", "sub", "aud", "iss"]},
        )
        return UUID(claims["sub"])
    except (jwt.PyJWTError, ValueError, KeyError) as exc:
        raise AuthenticationError("Your session is invalid or has expired. Sign in again.") from exc


def get_current_user_id(request: Request) -> UUID:
    settings: Settings = request.app.state.settings
    if settings.dev_auth_enabled:
        return settings.dev_user_id
    if not settings.supabase_url:
        raise AuthenticationError(
            "Authentication is not configured: set SUPABASE_URL (Supabase Auth) in "
            "production, or APP_ENV=development in backend/.env for local use."
        )
    token = _token(request)
    if not token:
        raise AuthenticationError("Sign in to use Recall.")
    user_id = verify_token(token, settings)
    # An access token stays valid for up to an hour after its account is deleted.
    # A camera still running on one must not start the account's data again.
    if str(user_id) in request.app.state.container.deleted_users:
        raise AuthenticationError("This account was deleted.")
    return user_id
