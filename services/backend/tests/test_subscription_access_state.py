"""One-document persistence, optimistic concurrency and no legacy tables."""

import json
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base
from app.db.models import Settings
from app.models.settings import Subscription
from app.models.subscription_response_policy import Notice, ResponseRule
from app.subscription.adapters.access_http import read_subscription_access, update_subscription_access


@pytest.mark.asyncio
async def test_atomic_subscription_access_configuration_and_conflict(tmp_path):
    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "access.db"))
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        tables = set(Base.metadata.tables)
        assert "subscription_response_policy" not in tables
        assert "subscription_firewall_config" not in tables
        assert "subscription_device_events" in tables
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    seed_file = Path(__file__).parents[1] / "app/db/migrations/bootstrap_seed.json"
    seed = json.loads(seed_file.read_text())["settings"][0]["subscription"]
    try:
        async with sessions() as db:
            db.add(Settings(webhook={}, notification_enable={}, hwid={}, general={},
                            subscription=Subscription.model_validate(seed).model_dump(mode="json")))
            await db.commit()
        with (
            patch("app.subscription.adapters.access_http.refresh_caches", new_callable=AsyncMock) as cache,
            patch("app.subscription.adapters.access_http.message_router.publish", new_callable=AsyncMock) as publish,
        ):
            async with sessions() as db:
                original = await read_subscription_access(db)
                unchanged = await update_subscription_access(db, original)
                assert unchanged.etag == original.etag
                assert cache.await_count == 0 and publish.await_count == 0

                changed = original.model_copy(deep=True)
                changed.hwid.fallback_limit = 5
                changed.config.update_interval = 17
                changed.config.device_events.webhook_url = "https://example.com/events"
                changed.config.response_policy.notices = {
                    "device_limit": {"en": Notice(title="Limit", lines=["Remove a device"])}
                }
                changed.config.response_policy.rules = [
                    ResponseRule(id="notice", name="Notice", reason="device_limit", mode="notice_200")
                ]
                persisted = await update_subscription_access(db, changed)
                assert persisted.etag != original.etag
                assert cache.await_count == 1 and publish.await_count == 1
                assert persisted.config.update_interval == 17

            async with sessions() as db:
                restored = await read_subscription_access(db)
                assert restored.etag == persisted.etag
                assert restored.hwid.fallback_limit == 5
                assert restored.config.response_policy.rules[0].id == "notice"
                row = (await db.execute(select(Settings))).scalar_one()
                assert row.subscription["device_events"]["webhook_url"] == "https://example.com/events"

                with pytest.raises(HTTPException) as stale:
                    await update_subscription_access(db, original)
                assert stale.value.status_code == 409
                assert (await read_subscription_access(db)).etag == persisted.etag

                attack = restored.model_copy(deep=True)
                attack.config.device_events.webhook_url = "http://127.0.0.1:8000/admin"
                with pytest.raises(HTTPException) as invalid:
                    await update_subscription_access(db, attack)
                assert invalid.value.status_code == 422
                assert (await read_subscription_access(db)).etag == persisted.etag
                assert cache.await_count == 1 and publish.await_count == 1
                backup = original.model_copy(update={"etag": restored.etag})
                rolled_back = await update_subscription_access(db, backup)
                assert rolled_back == original
                only_device = original.model_copy(deep=True)
                only_device.hwid.forced = not only_device.hwid.forced
                assert (await update_subscription_access(db, only_device)).etag != original.etag
                with pytest.raises(HTTPException) as stale_device:
                    await update_subscription_access(db, changed)
                assert stale_device.value.status_code == 409
    finally:
        await engine.dispose()
