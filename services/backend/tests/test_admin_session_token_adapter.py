"""Local signed-session and shared signing-key contracts."""

from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

import jwt
import pytest

from app.admin_access.adapters import session_tokens
from app.credential_material.adapters import signing_key
from app.subscription.adapters import identity

FIXTURE_KEY = "local-session-test-key-only" * 2


@pytest.mark.asyncio
@pytest.mark.parametrize("expire_minutes", [0, 60])
async def test_db_session_claims_keep_binding_and_configured_lifetime(monkeypatch, expire_minutes):
    monkeypatch.setattr(session_tokens, "get_secret_key", AsyncMock(return_value=FIXTURE_KEY))
    monkeypatch.setattr(session_tokens, "jwt_settings", SimpleNamespace(access_token_expire_minutes=expire_minutes))
    token = await session_tokens.create_admin_token(7, "fixture-admin", "fixture-password-hash")
    claims = jwt.decode(token, FIXTURE_KEY, algorithms=["HS256"])
    payload = await session_tokens.get_admin_payload(token, secret_key=FIXTURE_KEY)
    assert payload["admin_id"] == 7
    assert payload["username"] == "fixture-admin"
    assert payload["binding"] == session_tokens.get_admin_token_binding("fixture-password-hash", FIXTURE_KEY)
    assert int(payload["created_at"].timestamp()) == claims["iat"]
    assert claims["access"] == "admin"
    if expire_minutes:
        assert expire_minutes * 60 <= claims["exp"] - claims["iat"] <= expire_minutes * 60 + 1
    else:
        assert "exp" not in claims


@pytest.mark.asyncio
@pytest.mark.parametrize(("scope", "accepted"), [("admin", True), ("sudo", True), ("subscription", False)])
async def test_legacy_admin_scopes_and_signature_are_checked(scope, accepted):
    token = jwt.encode({"sub": "fixture-admin", "access": scope}, FIXTURE_KEY, algorithm="HS256")
    payload = await session_tokens.get_admin_payload(token, secret_key=FIXTURE_KEY)
    assert (payload is not None) is accepted
    assert await session_tokens.get_admin_payload(token, secret_key="distinct-local-fixture-key" * 2) is None


@pytest.mark.asyncio
async def test_admin_and_public_feed_use_one_cached_signing_key(monkeypatch):
    @asynccontextmanager
    async def local_db():
        yield object()

    read_key = AsyncMock(return_value=FIXTURE_KEY)
    assert session_tokens.get_secret_key is signing_key.get_secret_key is identity.get_secret_key
    monkeypatch.setattr(signing_key, "GetDB", local_db)
    monkeypatch.setattr(signing_key, "get_jwt_secret_key", read_key)
    await signing_key.get_secret_key.cache.clear()
    try:
        assert await session_tokens.get_secret_key() == FIXTURE_KEY
        assert await identity.get_secret_key() == FIXTURE_KEY
        assert read_key.await_count == 1
    finally:
        await signing_key.get_secret_key.cache.clear()
