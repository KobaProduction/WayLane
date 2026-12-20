import asyncio
from uuid import UUID

import pytest
from fastapi import status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.db.crud.hwid import get_subscription_hwid_count, register_subscription_hwid, reset_subscription_hwids
from app.db.models import Subscription, SubscriptionHWID
from app.models.settings import HWIDSettings
from app.settings import refresh_caches
from tests.api import DATABASE_URL, IS_SQLITE, TestSession, client
from tests.api.helpers import (
    auth_headers,
    create_admin,
    delete_admin,
    unique_name,
)


async def _get_internal_subscription_uuid(db, uuid: str) -> UUID:
    return (await db.execute(select(Subscription.uuid).where(Subscription.uuid == UUID(uuid)))).scalar_one()


async def _set_user_hwid_limit(subscription_uuid: UUID, hwid_limit: int | None) -> None:
    async with TestSession() as session:
        await reset_subscription_hwids(session, subscription_uuid)
        db_user = (await session.execute(select(Subscription).where(Subscription.uuid == subscription_uuid))).scalar_one()
        db_user.hwid_limit = hwid_limit
        await session.commit()


async def _reset_user_hwids(subscription_uuid: UUID) -> None:
    async with TestSession() as session:
        await reset_subscription_hwids(session, subscription_uuid)


@pytest.mark.asyncio
async def test_register_subscription_hwid_upserts_existing_row(access_token, active_subscription_factory):
    subscription = active_subscription_factory()

    try:
        async with TestSession() as session:
            await register_subscription_hwid(session, await _get_internal_subscription_uuid(session, subscription["uuid"]), "device-dup", "Android", "14", "Pixel 8")
            inserted = (
                await session.execute(
                    select(SubscriptionHWID).where(
                        SubscriptionHWID.subscription_uuid == await _get_internal_subscription_uuid(session, subscription["uuid"]), SubscriptionHWID.hwid == "device-dup"
                    )
                )
            ).scalar_one()
            first_last_used_at = inserted.last_used_at

        async with TestSession() as session:
            await register_subscription_hwid(session, await _get_internal_subscription_uuid(session, subscription["uuid"]), "device-dup")
            updated = (
                await session.execute(
                    select(SubscriptionHWID).where(
                        SubscriptionHWID.subscription_uuid == await _get_internal_subscription_uuid(session, subscription["uuid"]), SubscriptionHWID.hwid == "device-dup"
                    )
                )
            ).scalar_one()
            rows = (
                (
                    await session.execute(
                        select(SubscriptionHWID).where(
                            SubscriptionHWID.subscription_uuid == await _get_internal_subscription_uuid(session, subscription["uuid"]), SubscriptionHWID.hwid == "device-dup"
                        )
                    )
                )
                .scalars()
                .all()
            )

        assert len(rows) == 1
        assert updated.id == inserted.id
        assert updated.device_os == "Android"
        assert updated.os_version == "14"
        assert updated.device_model == "Pixel 8"
        assert updated.last_used_at >= first_last_used_at
    finally:
        async with TestSession() as session:
            await reset_subscription_hwids(session, await _get_internal_subscription_uuid(session, subscription["uuid"]))
        client.delete(f"/api/subscriptions/{subscription['uuid']}", headers=auth_headers(access_token))


def test_hwid_workflow(access_token, active_subscription_factory):
    """
    Test the full HWID workflow:
    1. Create a user
    2. Fetch subscription with HWID headers (Registration)
    3. Verify HWID is registered via Admin API
    4. Fetch subscription with different HWID (Limit check)
    5. Delete HWID via Admin API
    6. Reset all HWIDs for user
    """
    # 1. Create a user
    user = active_subscription_factory()
    subscription_uuid = user["uuid"]
    sub_url = user["url"]
    assert user["device_limit"] is None

    try:
        # 2. Fetch subscription with HWID headers (Registration)
        hwid1 = "device-ios-123"
        headers1 = {"X-HWID": hwid1, "X-Device-OS": "iOS", "X-Ver-OS": "16.5", "X-Device-Model": "iPhone 14"}
        response = client.get(sub_url, headers=headers1)
        assert response.status_code == status.HTTP_200_OK

        # 3. Verify HWID is registered via Admin API
        response = client.get(f"/api/subscriptions/{subscription_uuid}/devices", headers=auth_headers(access_token))
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert data["count"] == 1
        item = data["devices"][0]
        assert item["hwid"] == hwid1
        assert item["device_os"] == "iOS"
        assert item["os_version"] == "16.5"
        assert item["device_model"] == "iPhone 14"

        # 4. Fetch subscription with different HWID (Up to limit)
        # fallback_limit is 3 in conftest.py
        response = client.get(sub_url, headers={"X-HWID": "device-2"})
        assert response.status_code == status.HTTP_200_OK
        response = client.get(sub_url, headers={"X-HWID": "device-3"})
        assert response.status_code == status.HTTP_200_OK

        response = client.get(f"/api/subscriptions/{subscription_uuid}/devices", headers=auth_headers(access_token))
        assert response.json()["count"] == 3

        # 4b. 4th device should fail
        response = client.get(sub_url, headers={"X-HWID": "device-4"})
        assert response.status_code == status.HTTP_403_FORBIDDEN
        assert "Device limit reached" in response.json()["detail"]

        # 5. Delete one HWID via Admin API
        response = client.delete(f"/api/subscriptions/{subscription_uuid}/devices/{hwid1}", headers=auth_headers(access_token))
        assert response.status_code == status.HTTP_200_OK

        response = client.get(f"/api/subscriptions/{subscription_uuid}/devices", headers=auth_headers(access_token))
        assert response.json()["count"] == 2

        # 6. Reset all HWIDs for user
        response = client.post(f"/api/subscriptions/{subscription_uuid}/devices/reset", headers=auth_headers(access_token))
        assert response.status_code == status.HTTP_200_OK

        response = client.get(f"/api/subscriptions/{subscription_uuid}/devices", headers=auth_headers(access_token))
        assert response.json()["count"] == 0

    finally:
        client.delete(f"/api/subscriptions/{user['uuid']}", headers=auth_headers(access_token))


@pytest.mark.asyncio
async def test_hwid_enabled_applies_to_users_with_explicit_limit(access_token, active_subscription_factory):
    user = active_subscription_factory()

    try:
        await _set_user_hwid_limit(UUID(user["uuid"]), 1)

        response = client.get(user["url"], headers={"X-HWID": "explicit-device-1"})
        assert response.status_code == status.HTTP_200_OK

        response = client.get(user["url"], headers={"X-HWID": "explicit-device-2"})
        assert response.status_code == status.HTTP_403_FORBIDDEN
        assert "Device limit reached" in response.json()["detail"]

        response = client.get(f"/api/subscriptions/{user['uuid']}/devices", headers=auth_headers(access_token))
        assert response.json()["count"] == 1
        assert response.json()["devices"][0]["hwid"] == "explicit-device-1"
    finally:
        await _reset_user_hwids(UUID(user["uuid"]))
        client.delete(f"/api/subscriptions/{user['uuid']}", headers=auth_headers(access_token))


@pytest.mark.asyncio
async def test_hwid_enabled_applies_fallback_to_user_without_limit(access_token, active_subscription_factory):
    user = active_subscription_factory()

    try:
        await _set_user_hwid_limit(UUID(user["uuid"]), None)

        for index in range(3):
            response = client.get(user["url"], headers={"X-HWID": f"null-limit-device-{index}"})
            assert response.status_code == status.HTTP_200_OK

        response = client.get(user["url"], headers={"X-HWID": "null-limit-device-4"})
        assert response.status_code == status.HTTP_403_FORBIDDEN
        assert "Device limit reached" in response.json()["detail"]

        response = client.get(f"/api/subscriptions/{user['uuid']}/devices", headers=auth_headers(access_token))
        assert response.json()["count"] == 3
    finally:
        await _reset_user_hwids(UUID(user["uuid"]))
        client.delete(f"/api/subscriptions/{user['uuid']}", headers=auth_headers(access_token))


@pytest.mark.asyncio
async def test_hwid_forced_applies_fallback_to_user_without_limit(access_token, active_subscription_factory, monkeypatch):
    from app.models.settings import HWIDSettings
    from app.subscription.adapters import public_feed as subscription_module

    user = active_subscription_factory()

    try:
        await _set_user_hwid_limit(UUID(user["uuid"]), None)

        async def forced_hwid_settings() -> HWIDSettings:
            return HWIDSettings(enabled=True, forced=True, fallback_limit=3, min_limit=1, max_limit=0)

        monkeypatch.setattr(subscription_module, "hwid_settings", forced_hwid_settings)

        response = client.get(user["url"], headers={"Accept-Language": "en"})
        assert response.status_code == status.HTTP_403_FORBIDDEN
        assert response.json()["detail"] == "Enable device ID (HWID)"

        for index in range(3):
            response = client.get(user["url"], headers={"X-HWID": f"forced-fallback-device-{index}"})
            assert response.status_code == status.HTTP_200_OK

        response = client.get(user["url"], headers={"X-HWID": "forced-fallback-device-4"})
        assert response.status_code == status.HTTP_403_FORBIDDEN
        assert "Device limit reached" in response.json()["detail"]

        response = client.get(f"/api/subscriptions/{user['uuid']}/devices", headers=auth_headers(access_token))
        assert response.json()["count"] == 3
    finally:
        await _reset_user_hwids(UUID(user["uuid"]))
        client.delete(f"/api/subscriptions/{user['uuid']}", headers=auth_headers(access_token))


def test_hwid_respects_admin_role_policy(access_token, active_subscription_factory):
    def _login(username: str, password: str) -> str:
        response = client.post(
            "/api/admin/token",
            data={"username": username, "password": password, "grant_type": "password"},
        )
        assert response.status_code == status.HTTP_200_OK
        return response.json()["access_token"]

    def _create_role(mode: str) -> dict:
        payload = {
            "name": unique_name(f"role_hwid_{mode}"),
            "permissions": {
                "subscriptions": {"create": True, "read": {"scope": 2}, "delete": {"scope": 2}},
            },
            "limits": {},
            "features": {},
            "access": {},
            "hwid": {"mode": mode, "forced": False},
        }
        response = client.post("/api/admin-role", headers=auth_headers(access_token), json=payload)
        assert response.status_code == status.HTTP_201_CREATED
        return response.json()

    role_disabled = _create_role("disabled")
    role_use_global = _create_role("use_global")
    admin_disabled = create_admin(access_token, role_id=role_disabled["id"])
    admin_use_global = create_admin(access_token, role_id=role_use_global["id"])
    user_disabled = None
    user_use_global = None

    try:
        disabled_token = _login(admin_disabled["username"], admin_disabled["password"])
        use_global_token = _login(admin_use_global["username"], admin_use_global["password"])

        user_disabled = active_subscription_factory(creator_token=disabled_token)
        user_use_global = active_subscription_factory(creator_token=use_global_token)

        disabled_sub_response = client.get(user_disabled["url"], headers={"X-HWID": "disabled-device"})
        assert disabled_sub_response.status_code == status.HTTP_200_OK

        use_global_sub_response = client.get(user_use_global["url"], headers={"X-HWID": "global-device"})
        assert use_global_sub_response.status_code == status.HTTP_200_OK

        disabled_hwids = client.get(f"/api/subscriptions/{user_disabled['uuid']}/devices", headers=auth_headers(access_token)).json()
        use_global_hwids = client.get(
            f"/api/subscriptions/{user_use_global['uuid']}/devices", headers=auth_headers(access_token)
        ).json()

        assert disabled_hwids["count"] == 0
        assert use_global_hwids["count"] == 1
        assert use_global_hwids["devices"][0]["hwid"] == "global-device"
    finally:
        if user_disabled is not None:
            client.delete(f"/api/subscriptions/{user_disabled['uuid']}", headers=auth_headers(access_token))
        if user_use_global is not None:
            client.delete(f"/api/subscriptions/{user_use_global['uuid']}", headers=auth_headers(access_token))
        delete_admin(access_token, admin_disabled["username"])
        delete_admin(access_token, admin_use_global["username"])
        client.delete(f"/api/admin-role/{role_disabled['id']}", headers=auth_headers(access_token))
        client.delete(f"/api/admin-role/{role_use_global['id']}", headers=auth_headers(access_token))


def test_hwid_override_mode_with_custom_limits(access_token, active_subscription_factory):
    """Test that override mode allows custom limits to take effect."""

    def _login(username: str, password: str) -> str:
        response = client.post(
            "/api/admin/token",
            data={"username": username, "password": password, "grant_type": "password"},
        )
        assert response.status_code == status.HTTP_200_OK
        return response.json()["access_token"]

    # Create role with override mode and custom fallback_limit=2 (global is 3)
    payload = {
        "name": unique_name("role_hwid_override"),
        "permissions": {
            "subscriptions": {"create": True, "read": {"scope": 2}, "delete": {"scope": 2}},
        },
        "limits": {},
        "features": {},
        "access": {},
        "hwid": {"mode": "override", "forced": False, "fallback_limit": 2},
    }
    response = client.post("/api/admin-role", headers=auth_headers(access_token), json=payload)
    assert response.status_code == status.HTTP_201_CREATED
    role = response.json()
    admin = create_admin(access_token, role_id=role["id"])
    user = None

    try:
        token = _login(admin["username"], admin["password"])
        user = active_subscription_factory(creator_token=token)

        # Register 2 devices (the override fallback_limit)
        client.get(user["url"], headers={"X-HWID": "ov-device-1"})
        client.get(user["url"], headers={"X-HWID": "ov-device-2"})

        # 3rd device should fail (override limit is 2, not global 3)
        response = client.get(user["url"], headers={"X-HWID": "ov-device-3"})
        assert response.status_code == status.HTTP_403_FORBIDDEN
        assert "Device limit reached" in response.json()["detail"]
    finally:
        if user is not None:
            client.delete(f"/api/subscriptions/{user['uuid']}", headers=auth_headers(access_token))
        delete_admin(access_token, admin["username"])
        client.delete(f"/api/admin-role/{role['id']}", headers=auth_headers(access_token))


@pytest.mark.asyncio
async def test_blank_hwid_header_counts_as_absent(access_token, active_subscription_factory):
    user = active_subscription_factory()

    try:
        await _reset_user_hwids(UUID(user["uuid"]))
        missing = client.get(user["url"])
        assert missing.status_code == status.HTTP_403_FORBIDDEN
        for blank in ("", "   "):
            response = client.get(user["url"], headers={"X-HWID": blank})
            assert response.status_code == missing.status_code
            assert response.json() == missing.json()

        response = client.get(user["url"], headers={"X-HWID": "x" * 257})
        assert response.status_code == status.HTTP_400_BAD_REQUEST

        response = client.get(f"/api/subscriptions/{user['uuid']}/devices", headers=auth_headers(access_token))
        assert response.json()["count"] == 0
    finally:
        await _reset_user_hwids(UUID(user["uuid"]))
        client.delete(f"/api/subscriptions/{user['uuid']}", headers=auth_headers(access_token))


@pytest.mark.asyncio
async def test_hwid_with_control_characters_is_rejected(access_token, active_subscription_factory):
    user = active_subscription_factory()

    try:
        await _reset_user_hwids(UUID(user["uuid"]))
        # Raw header bytes: Starlette decodes them as latin-1, so 0x85 and 0x9f arrive as C1 controls.
        for hwid in (b"device\x01one", b"device\x7fone", b"device\x85one", b"device\x9fone"):
            response = client.get(user["url"], headers={"X-HWID": hwid})
            assert response.status_code == status.HTTP_400_BAD_REQUEST, hwid

        response = client.get(f"/api/subscriptions/{user['uuid']}/devices", headers=auth_headers(access_token))
        assert response.json()["count"] == 0
    finally:
        await _reset_user_hwids(UUID(user["uuid"]))
        client.delete(f"/api/subscriptions/{user['uuid']}", headers=auth_headers(access_token))


@pytest.mark.asyncio
async def test_long_device_info_headers_are_clipped(access_token, active_subscription_factory):
    user = active_subscription_factory()
    headers = {
        "X-HWID": "long-info-device",
        "X-Device-OS": "o" * 300,
        "X-Ver-OS": "v" * 300,
        "X-Device-Model": "m" * 300,
    }

    try:
        await _reset_user_hwids(UUID(user["uuid"]))
        response = client.get(user["url"], headers=headers)
        assert response.status_code == status.HTTP_200_OK

        response = client.get(f"/api/subscriptions/{user['uuid']}/devices", headers=auth_headers(access_token))
        assert response.json()["count"] == 1
        item = response.json()["devices"][0]
        assert item["device_os"] == "o" * 256
        assert item["os_version"] == "v" * 128
        assert item["device_model"] == "m" * 256
    finally:
        await _reset_user_hwids(UUID(user["uuid"]))
        client.delete(f"/api/subscriptions/{user['uuid']}", headers=auth_headers(access_token))


@pytest.mark.asyncio
async def test_concurrent_registrations_respect_device_limit(access_token, active_subscription_factory):
    if ":memory:" in DATABASE_URL:
        pytest.skip("needs a database that separate connections share")

    user = active_subscription_factory()
    # Independent connections, so the parent-row lock is really contended.
    racing_engine = create_async_engine(
        DATABASE_URL, poolclass=NullPool, connect_args={"timeout": 30} if IS_SQLITE else {}
    )
    racing_session = async_sessionmaker(racing_engine, expire_on_commit=False)

    async def register(hwid: str) -> bool:
        async with racing_session() as session:
            return await register_subscription_hwid(session, UUID(user["uuid"]), hwid, limit=1)

    try:
        await _set_user_hwid_limit(UUID(user["uuid"]), 1)

        results = await asyncio.gather(*(register(f"race-device-{index}") for index in range(4)))

        assert sorted(results) == [False, False, False, True]
        async with TestSession() as session:
            assert await get_subscription_hwid_count(session, UUID(user["uuid"])) == 1
    finally:
        await racing_engine.dispose()
        await _reset_user_hwids(UUID(user["uuid"]))
        client.delete(f"/api/subscriptions/{user['uuid']}", headers=auth_headers(access_token))


def test_subscription_info_and_raw_omit_proxy_credentials(access_token, active_subscription_factory):
    user = active_subscription_factory()

    try:
        response = client.get(f"{user['url']}/info")
        assert response.status_code == status.HTTP_200_OK
        assert response.json()["subscription_uuid"] == user["uuid"]
        assert "proxy_settings" not in response.json()

        response = client.get(f"{user['url']}/raw")
        assert response.status_code == status.HTTP_200_OK
        assert response.json()["body"]["user"]["subscription_uuid"] == user["uuid"]
        assert "proxy_settings" not in response.json()["body"]["user"]
    finally:
        client.delete(f"/api/subscriptions/{user['uuid']}", headers=auth_headers(access_token))


@pytest.mark.parametrize("require_hwid_for_manual_sub", [False, True])
def test_raw_subscription_respects_manual_sub_hwid_gate(access_token, active_subscription_factory, monkeypatch, require_hwid_for_manual_sub):
    from app.subscription.adapters import public_feed as subscription_module

    async def gated_hwid_settings() -> HWIDSettings:
        return HWIDSettings(
            enabled=True,
            forced=True,
            require_hwid_for_manual_sub=require_hwid_for_manual_sub,
            # A positive fallback cap independently requires device identity.
            fallback_limit=None,
            min_limit=1,
            max_limit=0,
        )

    async def fake_fetch_config(self, db, user, client_type):
        return "vless://gate-check", "text/plain"

    monkeypatch.setattr(subscription_module, "hwid_settings", gated_hwid_settings)
    monkeypatch.setattr(subscription_module.SubscriptionOperation, "fetch_config", fake_fetch_config)
    user = active_subscription_factory()

    try:
        response = client.get(f"{user['url']}/raw")
        assert response.status_code == status.HTTP_200_OK
        expected = [] if require_hwid_for_manual_sub else ["vless://gate-check"]
        assert response.json()["body"]["links"] == expected
        devices = client.get(f"/api/subscriptions/{user['uuid']}/devices", headers=auth_headers(access_token))
        assert devices.status_code == status.HTTP_200_OK
        assert devices.json()["count"] == 0
    finally:
        client.delete(f"/api/subscriptions/{user['uuid']}", headers=auth_headers(access_token))


@pytest.mark.parametrize("matched_target", [None, "block"])
def test_unsupported_client_does_not_register_hwid(
    access_token, active_subscription_factory, monkeypatch, mock_settings, matched_target,
):
    rules = [{"pattern": "^UnsupportedApp$", "target": matched_target}] if matched_target else []
    user = active_subscription_factory()

    try:
        with monkeypatch.context() as settings_patch:
            settings_patch.setitem(mock_settings["subscription"], "rules", rules)
            asyncio.run(refresh_caches())
            response = client.get(user["url"], headers={
                "User-Agent": "UnsupportedApp", "Accept-Language": "en", "X-HWID": "unsupported-app-device",
            })
            assert response.status_code == status.HTTP_406_NOT_ACCEPTABLE
            assert response.json()["detail"] == "Unsupported format or app"

            response = client.get(f"/api/subscriptions/{user['uuid']}/devices", headers=auth_headers(access_token))
            assert response.status_code == status.HTTP_200_OK
            assert response.json()["count"] == 0
    finally:
        # The context restored the fixture's rules; don't leave their override cached.
        asyncio.run(refresh_caches())
        asyncio.run(_reset_user_hwids(UUID(user["uuid"])))
        client.delete(f"/api/subscriptions/{user['uuid']}", headers=auth_headers(access_token))
