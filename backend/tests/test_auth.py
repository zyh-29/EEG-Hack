"""Production auth: Supabase access tokens verified with the project's public key."""

from __future__ import annotations

import time
import uuid
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient

from app.core import auth
from app.factory import create_app
from tests.conftest import image_bytes, make_settings

SUPABASE = "https://example.supabase.co"
KEY = ec.generate_private_key(ec.SECP256R1())
OTHER_KEY = ec.generate_private_key(ec.SECP256R1())


def token(sub: str, *, key=KEY, aud: str = "authenticated", iss: str = f"{SUPABASE}/auth/v1", exp: int = 3600) -> str:
    now = int(time.time())
    claims = {"sub": sub, "aud": aud, "iss": iss, "iat": now, "exp": now + exp, "role": "authenticated"}
    return jwt.encode(claims, key, algorithm="ES256", headers={"kid": "k1"})


@pytest.fixture
def prod(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    # The JWKS endpoint serves the public half of KEY.
    fake = SimpleNamespace(get_signing_key_from_jwt=lambda _t: SimpleNamespace(key=KEY.public_key()))
    monkeypatch.setattr(auth, "_jwks_client", lambda _s: fake)
    settings = make_settings(tmp_path, app_env="production", supabase_url=SUPABASE)
    with TestClient(create_app(settings)) as c:
        yield c


def bearer(t: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {t}"}


def test_valid_token_is_the_user(prod: TestClient) -> None:
    alice, bob = str(uuid.uuid4()), str(uuid.uuid4())
    files = {"image": ("a.jpg", image_bytes(), "image/jpeg")}
    r = prod.post("/api/camera/capture", files=files, data={"object_label": "wallet"}, headers=bearer(token(alice)))
    assert r.status_code in (200, 201), r.text
    frame_id = r.json()["frame"]["id"]

    assert prod.get("/api/memories", headers=bearer(token(alice))).json()["total"] == 1
    # Another user sees nothing of Alice's, and can't fetch her frame.
    assert prod.get("/api/memories", headers=bearer(token(bob))).json()["total"] == 0
    assert prod.get(f"/api/memories/{frame_id}/image", headers=bearer(token(bob))).status_code == 404
    # <img> tags pass the token as a query parameter (GET only).
    assert prod.get(f"/api/memories/{frame_id}/image", params={"access_token": token(alice)}).status_code == 200


@pytest.mark.parametrize(
    "bad",
    [
        lambda u: token(u, key=OTHER_KEY),            # forged signature
        lambda u: token(u, exp=-60),                  # expired
        lambda u: token(u, aud="anon"),               # wrong audience
        lambda u: token(u, iss="https://evil.example/auth/v1"),  # other project
        lambda u: "not-a-jwt",
    ],
)
def test_bad_tokens_are_rejected(prod: TestClient, bad) -> None:
    r = prod.get("/api/memories", headers=bearer(bad(str(uuid.uuid4()))))
    assert r.status_code == 401


def test_no_token_and_no_dev_user(prod: TestClient) -> None:
    assert prod.get("/api/memories").status_code == 401
    # Query-string tokens are only accepted for GET (not for uploads).
    t = token(str(uuid.uuid4()))
    files = {"image": ("a.jpg", image_bytes(), "image/jpeg")}
    assert prod.post(f"/api/camera/capture?access_token={t}", files=files).status_code == 401


def test_health_stays_public(prod: TestClient) -> None:
    assert prod.get("/api/health").status_code == 200


def test_inventory_needs_a_token_and_is_private(prod: TestClient) -> None:
    alice, bob = bearer(token(str(uuid.uuid4()))), bearer(token(str(uuid.uuid4())))
    zone = {"x": 0.1, "y": 0.1, "width": 0.5, "height": 0.5}
    body = {"device_id": "aisle-3", "product": "Milk", "zone": zone}
    assert prod.post("/api/inventory", json=body).status_code == 401
    shelf_id = prod.post("/api/inventory", json=body, headers=alice).json()["id"]
    assert len(prod.get("/api/inventory", headers=alice).json()["shelves"]) == 1
    assert prod.get("/api/inventory", headers=bob).json()["shelves"] == []
    assert prod.put(f"/api/inventory/{shelf_id}", json={"product": "x"}, headers=bob).status_code == 404
    assert prod.delete(f"/api/inventory/{shelf_id}", headers=bob).status_code == 404
