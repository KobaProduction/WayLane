"""Use only synthetic credentials and a disposable ASGI/database fixture."""

import asyncio

import pytest
from sqlalchemy import delete, select
from sqlalchemy.exc import DBAPIError

from app.core_mutation.adapters import command as core
from app.db.models import Settings, node_agent_registrations
from app.models.admin import Token
from app.routers import passkey
from app.settings_management.domain import WEBHOOK_SECRET_UNCHANGED
from app.subscription.adapters import public_feed as subscription
from config import subscription_env_settings
from tests.api import TestSession, client
from tests.api.helpers import (
    XRAY_CONFIG,
    auth_headers,
    create_admin,
    create_core,
    delete_admin,
    delete_core,
    unique_name,
)

DRIVER_DETAIL = "synthetic-driver-diagnostic"
TOKEN = "synthetic-private-feed-token"
DESTINATION = "https://first.example.invalid/hook"
OTHER = "https://second.example.invalid/hook"
ORIGINAL_SECRET = "synthetic-settings-first-secret"
OTHER_SECRET = "synthetic-settings-second-secret"
REPLACEMENT = "synthetic-settings-rotated-secret"


async def fail_database(*_args, **_kwargs):
    raise DBAPIError("synthetic-statement", {"value": DRIVER_DETAIL}, RuntimeError(DRIVER_DETAIL))


def assert_not_cached(response):
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["Pragma"] == "no-cache"


@pytest.mark.parametrize("legacy", [False, True])
def test_database_503_never_logs_native_or_legacy_feed_credentials(monkeypatch, caplog, legacy):
    monkeypatch.setattr(subscription.SubscriptionOperation, "user_subscription", fail_database)
    caplog.set_level("WARNING", logger="app-factory")
    prefix = "/old/panel" if legacy else "/" + subscription_env_settings.path.strip("/")
    response = client.get(f"{prefix}/{TOKEN}", headers={"User-Agent": "local-test"})
    assert response.status_code == 503
    assert response.json() == {"detail": "Database temporarily unavailable"}
    assert response.headers["Cache-Control"] == "no-store"
    warnings = [record for record in caplog.records if record.name == "app-factory"]
    assert len(warnings) == 1 and warnings[0].exc_info is None
    assert "Database unavailable on route" in warnings[0].getMessage()
    assert TOKEN not in caplog.text and DRIVER_DETAIL not in caplog.text
    assert TOKEN not in response.text and DRIVER_DETAIL not in response.text


@pytest.mark.parametrize("update", [False, True])
def test_core_database_failure_keeps_400_without_driver_text(access_token, monkeypatch, caplog, update):
    caplog.set_level("WARNING", logger="core-operation")
    auth = auth_headers(access_token)
    created = create_core(access_token) if update else None
    payload = {"name": unique_name("private-core"), "type": "xray", "config": XRAY_CONFIG,
               "exclude_inbound_tags": [], "fallbacks_inbound_tags": []}
    try:
        if created:
            view = client.get(f"/api/core/{created['id']}", headers=auth)
            assert view.status_code == 200 and view.json()["config"] == created["config"]
            assert_not_cached(view)
            monkeypatch.setattr(core, "modify_core_config", fail_database)
            response = client.put(f"/api/core/{created['id']}?restart_nodes=false", headers=auth, json=payload)
        else:
            monkeypatch.setattr(core, "create_core_config", fail_database)
            response = client.post("/api/core", headers=auth, json=payload)
        assert response.status_code == 400
        assert response.json() == {"detail": "Core configuration could not be saved"}
        warnings = [record for record in caplog.records if record.name == "core-operation"]
        assert any("persistence failed" in item.getMessage() and item.exc_info is None for item in warnings)
        assert DRIVER_DETAIL not in caplog.text and DRIVER_DETAIL not in response.text
    finally:
        if created:
            delete_core(access_token, created["id"])


def endpoint(url, secret):
    return {"url": url, "secret": secret}


def save_webhooks(auth, destinations, timeout=30):
    return client.put("/api/settings", headers=auth, json={
        "webhook": {"enable": False, "timeout": timeout, "recurrent": 3, "webhooks": destinations},
    })


async def saved_webhooks():
    async with TestSession() as session:
        value = await session.scalar(select(Settings.webhook))
        return value["webhooks"]


def masked_webhooks(response):
    assert response.status_code == 200
    assert_not_cached(response)
    assert all(value not in response.text for value in (ORIGINAL_SECRET, OTHER_SECRET, REPLACEMENT))
    return response.json()["webhook"]["webhooks"]


def test_settings_mask_get_and_put_and_preserve_newest_secret_by_exact_destination(access_token):
    auth = auth_headers(access_token)
    entered = [endpoint(DESTINATION, ORIGINAL_SECRET), endpoint(OTHER, OTHER_SECRET)]
    masked = [endpoint(item["url"], WEBHOOK_SECRET_UNCHANGED) for item in entered]
    assert masked_webhooks(save_webhooks(auth, entered)) == masked
    old_view = masked_webhooks(client.get("/api/settings", headers=auth))
    assert old_view == masked
    assert masked_webhooks(save_webhooks(auth, [endpoint(DESTINATION, REPLACEMENT), masked[1]])) == masked
    assert masked_webhooks(save_webhooks(auth, list(reversed(old_view)), timeout=68)) == list(reversed(masked))
    assert asyncio.run(saved_webhooks()) == [entered[1], endpoint(DESTINATION, REPLACEMENT)]
    assert masked_webhooks(client.get("/api/settings", headers=auth)) == list(reversed(masked))

    changed_url = endpoint("https://first.example.invalid/new-target", WEBHOOK_SECRET_UNCHANGED)
    rejected = save_webhooks(auth, [masked[1], changed_url])
    assert rejected.status_code == 422
    assert rejected.json() == {"detail": "Enter a webhook secret for destinations without an unambiguous saved secret"}
    assert asyncio.run(saved_webhooks()) == [entered[1], endpoint(DESTINATION, REPLACEMENT)]

    cleared = endpoint(OTHER, "")
    assert masked_webhooks(save_webhooks(auth, [cleared, masked[0]])) == [cleared, masked[0]]
    assert asyncio.run(saved_webhooks()) == [cleared, endpoint(DESTINATION, REPLACEMENT)]


@pytest.mark.parametrize("shares_secret", [False, True])
def test_duplicate_destination_retains_only_unambiguous_secrets(access_token, shares_secret):
    auth = auth_headers(access_token)
    marker = endpoint(DESTINATION, WEBHOOK_SECRET_UNCHANGED)
    seeds = [endpoint(DESTINATION, ORIGINAL_SECRET),
             endpoint(DESTINATION, ORIGINAL_SECRET if shares_secret else OTHER_SECRET)]
    assert masked_webhooks(save_webhooks(auth, seeds)) == [marker, marker]
    assert masked_webhooks(save_webhooks(auth, [marker, marker], timeout=71)) == [marker, marker]
    assert asyncio.run(saved_webhooks()) == seeds
    removal = save_webhooks(auth, [marker])
    if shares_secret:
        assert masked_webhooks(removal) == [marker]
        assert asyncio.run(saved_webhooks()) == [seeds[0]]
    else:
        assert removal.status_code == 422
        assert asyncio.run(saved_webhooks()) == seeds


def test_login_passkey_and_api_key_success_responses_are_not_cacheable(access_token, monkeypatch):
    user = create_admin(access_token, role_id=2)
    try:
        login = client.post("/api/admin/token", data={
            "username": user["username"], "password": user["password"], "grant_type": "password",
        })
        assert login.status_code == 200 and login.json()["access_token"]
        assert_not_cached(login)
        private = auth_headers(login.json()["access_token"])
        issued = client.post("/api/api_key", headers=private, json={"name": unique_name("no-store")})
        assert issued.status_code == 201 and issued.json()["api_key"]
        assert_not_cached(issued)
        rotated = client.post(f"/api/api_key/{issued.json()['id']}/revoke", headers=private)
        assert rotated.status_code == 200 and rotated.json()["api_key"] != issued.json()["api_key"]
        assert_not_cached(rotated)

        async def fake_passkey_proof(*_args, **_kwargs):
            return Token(access_token="synthetic-local-session")

        monkeypatch.setattr(passkey, "authenticate_passkey", fake_passkey_proof)
        passkey_login = client.post("/api/admin/passkey/login/verify", json={"credential": {}})
        assert passkey_login.status_code == 200 and passkey_login.json()["access_token"]
        assert_not_cached(passkey_login)
    finally:
        delete_admin(access_token, user["username"])


def test_node_plaintext_enrollment_credentials_are_not_cacheable(access_token):
    auth = auth_headers(access_token)
    base = "/api/node-registry"
    created = client.post(f"{base}/classic", headers=auth)
    assert created.status_code == 201 and created.json()["node_token"]
    node = created.json()["node_uuid"]

    async def remove_node():
        async with TestSession() as session:
            await session.execute(delete(node_agent_registrations).where(node_agent_registrations.c.node_uuid == node))
            await session.commit()

    try:
        assert_not_cached(created)
        invite = client.post(f"{base}/discovery-tokens", headers=auth, json={"label": unique_name("no-store")})
        assert invite.status_code == 201 and invite.json()["discovery_token"]
        invite_id = invite.json()["id"]
        try:
            assert_not_cached(invite)
            rotated = client.post(f"{base}/discovery-tokens/{invite_id}/rotate", headers=auth, json={})
            assert rotated.status_code == 200 and rotated.json()["discovery_token"] != invite.json()["discovery_token"]
            assert_not_cached(rotated)
        finally:
            client.post(f"{base}/discovery-tokens/{invite_id}/revoke", headers=auth)
    finally:
        asyncio.run(remove_node())
