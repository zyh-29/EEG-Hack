"""Application configuration loaded from environment variables / backend/.env."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal
from uuid import UUID

from pydantic import AliasChoices, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_ROOT = Path(__file__).resolve().parents[2]

AppEnv = Literal["development", "test", "production"]
StorageMode = Literal["local", "supabase"]
VisionMode = Literal["mock"]
LLMMode = Literal["mock"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Defaults to production so a deployment that forgets APP_ENV never
    # silently enables the development user.
    app_env: AppEnv = "production"
    app_name: str = "Recall"
    app_version: str = "0.1.0"
    backend_host: str = "127.0.0.1"
    backend_port: int = 8000
    frontend_url: str = "http://localhost:3000"

    storage_mode: StorageMode = "local"
    vision_mode: VisionMode = "mock"
    llm_mode: LLMMode = "mock"

    supabase_url: str = ""
    # Accepts the new "secret" key (sb_secret_...) or the legacy service_role JWT.
    supabase_service_role_key: str = Field(
        default="",
        validation_alias=AliasChoices("SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"),
    )
    supabase_storage_bucket: str = "recall-frames"

    dev_user_id: UUID = UUID("00000000-0000-4000-8000-000000000001")
    local_data_dir: Path = Field(default=Path("./data"))
    max_upload_mb: int = Field(default=10, ge=1, le=50)
    signed_url_ttl_seconds: int = Field(default=3600, ge=60, le=86400)
    log_level: str = "INFO"

    @field_validator("local_data_dir")
    @classmethod
    def _resolve_data_dir(cls, value: Path) -> Path:
        # Relative paths are resolved against backend/, not the shell's cwd.
        return value if value.is_absolute() else (BACKEND_ROOT / value).resolve()

    @field_validator("frontend_url")
    @classmethod
    def _strip_slash(cls, value: str) -> str:
        return value.rstrip("/")

    @property
    def dev_auth_enabled(self) -> bool:
        """The fixed development user is only honoured outside production."""
        return self.app_env in ("development", "test")

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024

    @property
    def supabase_configured(self) -> bool:
        return bool(self.supabase_url and self.supabase_service_role_key)

    @property
    def cors_origins(self) -> list[str]:
        origins = {self.frontend_url}
        if self.app_env != "production":
            origins.update({"http://localhost:3000", "http://127.0.0.1:3000"})
        return sorted(origins)


@lru_cache
def get_settings() -> Settings:
    return Settings()
