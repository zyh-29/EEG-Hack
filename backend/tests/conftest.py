from __future__ import annotations

import io
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.core.config import Settings
from app.factory import create_app


def make_settings(tmp_path: Path, **overrides: object) -> Settings:
    base: dict[str, object] = {
        "app_env": "test",
        "storage_mode": "local",
        "vision_mode": "mock",
        "local_data_dir": tmp_path,
        "watch_settle_seconds": 0,
        "log_level": "WARNING",
        # Plan limits are tested in test_billing.py; elsewhere everything is unlocked.
        "billing_enforced": False,
        "whop_api_key": "",
        "whop_webhook_secret": "",
    }
    base.update(overrides)
    return Settings(_env_file=None, **base)  # type: ignore[arg-type]


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return make_settings(tmp_path)


@pytest.fixture
def client(settings: Settings) -> Iterator[TestClient]:
    with TestClient(create_app(settings)) as c:
        yield c


def image_bytes(fmt: str = "JPEG", size: tuple[int, int] = (320, 240), box: tuple[int, int] | None = None) -> bytes:
    """Gray image, optionally with a white square at `box` (x, y) to simulate an object."""
    img = Image.new("RGB", size, (90, 90, 90))
    if box:
        ImageDraw.Draw(img).rectangle([box[0], box[1], box[0] + 60, box[1] + 60], fill=(250, 250, 250))
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    return buf.getvalue()


@pytest.fixture
def make_image() -> Callable[..., bytes]:
    return image_bytes
