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
VisionMode = Literal["mock", "yolo_world"]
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
    frontend_url: str = "http://localhost:3000"

    storage_mode: StorageMode = "local"
    vision_mode: VisionMode = "mock"
    llm_mode: LLMMode = "mock"

    # Outside production: require a Supabase sign-in instead of using the
    # development user. Production always requires it.
    login_required: bool = False

    supabase_url: str = ""
    # Accepts the new "secret" key (sb_secret_...) or the legacy service_role JWT.
    supabase_service_role_key: str = Field(
        default="",
        validation_alias=AliasChoices("SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"),
    )
    supabase_storage_bucket: str = "recall-frames"

    # --- Object detection (VISION_MODE=yolo_world) ---------------------------
    # yolov8{s,m,l,x}-worldv2.pt. Measured on an M-series GPU: s ~14 ms, l ~37 ms,
    # x ~50 ms per analysis. x was the only size that told an AirPods case from a
    # phone in real test frames, and it only runs after the scene changes.
    vision_model: str = "yolov8x-worldv2.pt"
    # Comma-separated items to track. Each item may list several prompts the
    # detector should try, merged under the first name:
    #   name=prompt one|prompt two
    # "person" is always detected too (occlusion handling) but never stored.
    vision_classes: str = (
        "wallet=wallet|leather wallet,"
        # Keys are small and shiny; with fewer descriptions they are nearly always missed.
        "keys=keys|keychain|car key|bunch of keys|key ring|house key|metal key|set of keys on a ring,"
        "phone=phone|cell phone|smartphone,"
        "airpods=airpods|airpods case|white airpods case|earbuds case|wireless earbuds,"
        "headphones,laptop,laptop charger=laptop charger|power adapter,"
        "charging cable=charging cable|usb cable,glasses=glasses|eyeglasses,sunglasses,"
        "watch=watch|wristwatch|smartwatch,water bottle,mug=mug|coffee cup,backpack,"
        "handbag=handbag|purse,book,notebook,pen,remote control,umbrella,passport,"
        "id card=id card|credit card,tablet=tablet|ipad,computer mouse=computer mouse|mouse"
    )
    vision_confidence: float = Field(default=0.25, ge=0.01, le=0.99)
    # People: confidence needed to count as "someone is in view" (pauses
    # disappearance).
    person_confidence: float = Field(default=0.3, ge=0.01, le=0.99)
    # Recognize the user's own items (My items) with DINOv2 image matching.
    item_recognition: bool = True
    # Meaning-based search fallback with the local CLIP text model (yolo_world only).
    semantic_search: bool = True
    # Live 3D model of the surroundings (Space page). Loads its models on first
    # use and runs only while the page is open.
    space_3d: bool = True
    rig_reuse: bool = False
    rig_verify_s: float = Field(default=4., ge=.5, le=10.)
    rig_marker_free: bool = False
    rig_multiview: bool = False
    rig_capacity: int = Field(default=5, ge=1, le=12)
    rig_buffer_mb: int = Field(default=48, ge=1, le=256)
    rig_max_age_ms: int = Field(default=2500, ge=100, le=5000)
    rig_sync: Literal["best", "synchronized", "strict"] = "best"
    rig_excellent_ms: int = Field(default=50, gt=0)
    rig_good_ms: int = Field(default=100, gt=0)
    rig_degraded_ms: int = Field(default=200, gt=0)
    space_outlines: bool = True  # exact outlines: true sizes, angles and colors (39 MB model, ~0.1 s a picture)
    space_record_mode: Literal["handheld", "fixed"] = "handheld"
    space_record_rounds: int = Field(default=0, ge=0, le=60)
    # Inventory: seconds between stock checks of the marked shelves.
    stock_check_seconds: float = Field(default=2.0, ge=0.5, le=3600)
    # Per-item overrides for small/hard objects: "airpods=0.15,keys=0.15"
    vision_class_thresholds: str = "airpods=0.2,keys=0.18,pen=0.18,id card=0.18,charging cable=0.18"
    vision_device: str = "auto"  # auto | mps | cpu | cuda
    vision_models_dir: Path = Field(default=Path("./models"))

    # --- Watch mode (continuous camera) --------------------------------------
    watch_motion_threshold: float = Field(default=6.0, gt=0)  # mean abs pixel diff (0-255)
    # Per-pixel change (0-255, after brightness correction) that counts as "changed",
    # and how many changed pixels (on a 160x120 thumbnail) mean:
    watch_pixel_delta: float = Field(default=25.0, gt=0)
    watch_motion_pixels: int = Field(default=40, ge=1)  # ...something is moving (hand)
    watch_change_pixels: int = Field(default=15, ge=1)  # ...scene differs from last analysis
    # Optional: detections mostly inside a person's box need this confidence in
    # watch mode. Off (0) by default: it also discarded items held up to the
    # camera (wallet, ID, phone score ~0.3-0.4 when held).
    watch_held_min_confidence: float = Field(default=0.0, ge=0, le=1)
    # Analyses in a row that must miss an item before it is reported "disappeared"
    # (1 = immediately). 2 avoids false disappear alerts from one bad detection.
    watch_confirm_misses: int = Field(default=2, ge=1, le=5)
    # Delete Watch-mode frames older than this many days (0 = keep forever).
    # Manual captures and the latest sighting of every item are always kept.
    watch_retention_days: int = Field(default=0, ge=0, le=3650)
    watch_settle_seconds: float = Field(default=2.0, ge=0)
    watch_heartbeat_seconds: float = Field(default=300.0, ge=10)
    watch_move_threshold: float = Field(default=0.08, gt=0, le=1)  # center shift, frame fraction

    # --- Membership plans ------------------------------------------------------
    # Enforce plans (trial, then a paid plan). Tests turn this off so older tests
    # see everything unlocked.
    billing_enforced: bool = True
    # New accounts get this many days of full (Business) access without a card;
    # after that they drop to the Free plan (or, with the Free plan off, the app
    # locks) until they pick Home or Business.
    trial_days: float = Field(default=3, ge=0)
    # A free-forever plan with a smaller feature set for accounts whose trial has
    # ended without a paid plan. Off = the old behavior: the app locks instead.
    free_tier_enabled: bool = True
    # Display prices only; Whop charges whatever the plan is set to.
    tier_home_price_monthly: str = "$9.99"
    tier_pro_price_monthly: str = "$49.99"

    # --- Whop (payments + memberships) ----------------------------------------
    # Company API key from whop.com/dashboard/developer (server only, never the frontend).
    whop_api_key: str = ""
    # Signing secret of the webhook pointing at POST /api/billing/webhook.
    whop_webhook_secret: str = ""
    # biz_... id of the Whop business that sells the plans.
    whop_company_id: str = ""
    # https://api.whop.com/api/v1, or https://sandbox-api.whop.com/api/v1 for test cards.
    whop_api_base: str = "https://api.whop.com/api/v1"
    whop_api_version_date: str = ""  # optional Api-Version-Date pin
    # plan_... ids of the two monthly Whop plans (a.k.a. variants), no free trial
    # on Whop's side: the 3-day trial is Recall's own, and the card is taken at checkout.
    whop_plan_home_monthly: str = ""
    whop_plan_pro_monthly: str = ""
    # Not in production: the Plan page can switch plan, restart or end the trial (demo).
    billing_dev_override: bool = True

    # --- Suggestions (Pro): String cloud browsers + an LLM ---------------------
    # String API key from portal.usestring.ai (server only, never the frontend).
    string_api_key: str = ""
    # Browsers open at the same time. The free String plan allows 3.
    string_max_browsers: int = Field(default=3, ge=1, le=100)
    string_request_base: str = "https://request.usestring.ai/v1"
    string_browser_base: str = "https://browser.usestring.ai/v1"
    string_session_timeout: str = "5m"
    # Sites the browsers read, comma-separated. Supplier sites give a margin hint.
    suggestion_sources: str = "amazon.com,target.com,walmart.com,bestbuy.com,alibaba.com"
    suggestion_supplier_sources: str = "alibaba.com"
    # trend, fit, margin and demand weights for the final score.
    suggestion_weights: str = "trend=0.4,fit=0.35,margin=0.1,demand=0.15"
    # auto: Anthropic when ANTHROPIC_API_KEY is set, else the rule-based mock.
    suggestion_llm: Literal["auto", "mock", "anthropic"] = "auto"
    anthropic_api_key: str = ""
    anthropic_model: str = "claude-sonnet-5-5"

    # --- Bilt (hackathon track): Member MCP sign-in + Checkout -----------------
    # Member MCP (production, the member's own Bilt login). OAuth 2.1 + PKCE,
    # public client: no secret. The redirect must be exactly
    # http://127.0.0.1:<bilt_callback_port>/callback, so the backend opens a tiny
    # listener on that port while a sign-in is in progress.
    bilt_mcp_url: str = "https://mcp.bilt.com/mcp"
    bilt_auth_url: str = "https://www.bilt.com/realms/BILT/protocol/openid-connect/auth"
    bilt_token_url: str = "https://www.bilt.com/realms/BILT/protocol/openid-connect/token"
    bilt_client_id: str = "hackathon-connector"
    bilt_scope: str = "member:account:manage"
    bilt_callback_port: int = 45454
    # Pin the read-only MCP tool that proves a Bilt Card (see GET /api/bilt/tools).
    # Empty: the first read-only tool whose name mentions the card.
    bilt_card_tool: str = ""
    # A Bilt Card unlocks Home and Business for this many days after each successful check.
    bilt_free_days: int = Field(default=30, ge=1, le=365)
    # Checkout (staging, no real money). Server only: never the frontend.
    bilt_checkout_client_id: str = ""
    bilt_checkout_client_secret: str = ""
    bilt_checkout_token_url: str = (
        "https://staging.biltrewards.com/realms/enterprise-partner/protocol/openid-connect/token"
    )
    bilt_checkout_api_base: str = "https://staging.partnerapi.biltrewards.com"
    bilt_checkout_page_base: str = "https://staging.biltrewards.com/checkout"
    # Restock: add an item to the cart when this many days or fewer are left.
    restock_lead_days: float = Field(default=2.0, ge=0, le=30)
    # Restock: a gap this long between sightings means the pack ran out.
    restock_gone_hours: float = Field(default=12.0, gt=0, le=24 * 14)

    dev_user_id: UUID = UUID("00000000-0000-4000-8000-000000000001")
    local_data_dir: Path = Field(default=Path("./data"))
    max_upload_mb: int = Field(default=10, ge=1, le=50)
    signed_url_ttl_seconds: int = Field(default=3600, ge=60, le=86400)
    log_level: str = "INFO"

    @field_validator("local_data_dir", "vision_models_dir")
    @classmethod
    def _resolve_data_dir(cls, value: Path) -> Path:
        # Relative paths are resolved against backend/, not the shell's cwd.
        return value if value.is_absolute() else (BACKEND_ROOT / value).resolve()

    @field_validator("frontend_url", "whop_api_base")
    @classmethod
    def _strip_slash(cls, value: str) -> str:
        # One origin, or several separated by commas (e.g. production + preview).
        return ",".join(v.strip().rstrip("/") for v in value.split(",") if v.strip())

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    @property
    def dev_auth_enabled(self) -> bool:
        """The fixed development user is only honoured outside production."""
        return not self.is_production and not self.login_required

    @property
    def vision_prompts(self) -> dict[str, list[str]]:
        """Canonical item name -> detector prompts (the name itself is always one)."""
        out: dict[str, list[str]] = {}
        for raw in self.vision_classes.split(","):
            name, _, prompts = raw.partition("=")
            name = _norm(name)
            if not name:
                continue
            variants = [_norm(p) for p in prompts.split("|")] if prompts else []
            out[name] = list(dict.fromkeys([name, *[v for v in variants if v]]))
        return out

    @property
    def vision_thresholds(self) -> dict[str, float]:
        out: dict[str, float] = {}
        for raw in self.vision_class_thresholds.split(","):
            name, _, value = raw.partition("=")
            try:
                out[_norm(name)] = min(0.99, max(0.01, float(value)))
            except ValueError:
                continue
        return out

    @property
    def whop_configured(self) -> bool:
        return bool(self.whop_api_key)

    @property
    def bilt_checkout_configured(self) -> bool:
        return bool(self.bilt_checkout_client_id.strip() and self.bilt_checkout_client_secret.strip())

    @property
    def string_configured(self) -> bool:
        return bool(self.string_api_key.strip())

    @property
    def suggestion_weight_map(self) -> dict[str, float]:
        out = {"trend": 0.4, "fit": 0.35, "margin": 0.1, "demand": 0.15}
        for raw in self.suggestion_weights.split(","):
            name, _, value = raw.partition("=")
            try:
                if name.strip() in out:
                    out[name.strip()] = max(0.0, float(value))
            except ValueError:
                continue
        return out

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024

    @property
    def supabase_configured(self) -> bool:
        return bool(self.supabase_url and self.supabase_service_role_key)

    @property
    def cors_origins(self) -> list[str]:
        origins = set(self.frontend_url.split(","))
        if not self.is_production:
            origins.update({"http://localhost:3000", "http://127.0.0.1:3000"})
        return sorted(origins)


def _norm(text: str) -> str:
    return " ".join(text.strip().lower().split())


@lru_cache
def get_settings() -> Settings:
    return Settings()
