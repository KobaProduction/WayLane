"""Settings write ports and the existing ASGI route against a disposable SQLite database."""

from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base, get_db
from app.db.models import Settings
from app.models.admin import AdminDetails, AdminRoleData
from app.nats.message import MessageTopic
from app.routers.authentication import get_current
from app.routers.settings import router
from app.settings_management import adapters
from app.settings_management.application import write_general_settings
from app.settings_management.domain import SettingsPatch


@pytest.mark.asyncio
async def test_settings_commit_failure_never_refreshes_or_publishes():
    repository = AsyncMock()
    effects = AsyncMock()
    repository.commit_patch.side_effect = RuntimeError("fixture commit failure")
    with pytest.raises(RuntimeError, match="fixture commit failure"):
        await write_general_settings(SettingsPatch({"general": {"on_hold_timeout_action": "disable"}}), repository, effects)
    effects.refresh_local.assert_not_called()
    effects.announce_refresh.assert_not_called()


@pytest.mark.asyncio
async def test_refresh_failure_does_not_publish_or_repeat_commit():
    repository = AsyncMock()
    repository.commit_patch.return_value = {"general": None, "subscription": None}
    effects = AsyncMock()
    effects.refresh_local.side_effect = RuntimeError("fixture refresh failure")
    result = await write_general_settings(SettingsPatch({}), repository, effects)
    assert result.refreshed is False
    repository.commit_patch.assert_awaited_once()
    effects.announce_refresh.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("interrupt_refresh", [False, True])
async def test_settings_route_retains_auth_guard_projection_and_after_commit_order(tmp_path, monkeypatch, interrupt_refresh):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'settings-ports.db'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    app = FastAPI()
    app.include_router(router)
    calls = []
    variables = [{"key": "AUTHORITATIVE_TEST_MARKER", "value": "subscription-source"}]

    async def db():
        async with sessions() as session:
            yield session

    def actor(*, allow_update):
        return AdminDetails(username="settings-fixture", role=AdminRoleData(
            permissions={"settings": {"read": True, "read_general": True, "update": allow_update}}
        ))

    async def refresh():
        async with sessions() as session:
            current = (await session.execute(select(Settings))).scalar_one()
            assert current.general["on_hold_timeout_action"] == "disable"
            assert current.general["default_method"] == "aes-256-gcm"
            assert current.general["xray_usage_billing_enabled"] is True
            assert current.general["blazecore_usage_billing_enabled"] is True
            assert current.subscription["custom_variables"] == variables
        calls.append("refresh")
        if interrupt_refresh:
            raise ConnectionError("isolated refresh failure")

    async def publish(topic, message):
        assert calls == ["refresh"]
        assert (topic, message) == (MessageTopic.SETTING, {"action": "refresh"})
        calls.append("publish")

    app.dependency_overrides[get_db] = db
    app.dependency_overrides[get_current] = lambda: actor(allow_update=False)
    monkeypatch.setattr(adapters, "refresh_caches", refresh)
    monkeypatch.setattr(adapters.router, "publish", publish)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as session:
            session.add(Settings(
                webhook={"enable": False, "timeout": 1, "recurrent": 3},
                notification_enable={},
                subscription={"rules": [], "custom_variables": variables},
                hwid={},
                general={"default_method": "aes-256-gcm", "on_hold_timeout_action": "activate",
                         "xray_usage_billing_enabled": True,
                         "blazecore_usage_billing_enabled": True},
            ))
            await session.commit()
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture") as http:
            path = "/api/settings"
            body = {"general": {"on_hold_timeout_action": "disable"}}
            assert (await http.put(path, json=body)).status_code == 403
            app.dependency_overrides[get_current] = lambda: actor(allow_update=True)
            for forbidden in ({"hwid": {}}, {"subscription": {"rules": []}}, {"general": {"custom_variables": []}}):
                rejected = await http.put(path, json=forbidden)
                assert rejected.status_code == 410, rejected.text
                assert rejected.json()["detail"] == "Use PUT /api/subscription-access for subscription configuration"
            assert calls == []
            before = await http.get(path + "/general")
            assert before.status_code == 200 and before.json()["on_hold_timeout_action"] == "activate"
            assert before.json()["custom_variables"] == variables
            response = await http.put(path, json=body)
            assert response.status_code == 200, response.text
            assert response.json()["general"]["custom_variables"] == variables
            expected = "unconfirmed" if interrupt_refresh else "confirmed"
            assert response.headers["X-WayLane-Settings-Refresh"] == expected
            assert calls == (["refresh"] if interrupt_refresh else ["refresh", "publish"])
            after = await http.get(path + "/general")
            assert after.status_code == 200 and after.json()["on_hold_timeout_action"] == "disable"
            assert after.json()["default_method"] == "aes-256-gcm"
            assert after.json()["custom_variables"] == variables
    finally:
        await engine.dispose()
