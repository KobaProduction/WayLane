"""Native subscription device outbox: one durable event per state transition."""

from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base
from app.db.crud.hwid import (
    delete_subscription_hwid,
    register_subscription_hwid,
    reset_subscription_hwids,
)
from app.db.models import Subscription
from app.db.subscription_events import subscription_device_events
from app.device_webhook_delivery.adapters import runtime as device_webhook


@pytest.mark.asyncio
async def test_device_add_update_remove_reset_and_bounded_limit_event(tmp_path, monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "events.db"))
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def device_settings():
        return {"webhook_enabled": True, "webhook_url": "https://example.invalid/events"}

    triggered: list[str] = []
    monkeypatch.setattr(device_webhook, "load_device_settings", device_settings)
    monkeypatch.setattr(device_webhook, "dispatch_after_commit", triggered.append)

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    try:
        async with sessions() as db:
            sid = uuid4()
            db.add(Subscription(uuid=sid))
            await db.commit()

            assert await register_subscription_hwid(db, sid, "first", "Linux", "1", "Laptop", limit=1)
            assert await register_subscription_hwid(db, sid, "first", "Linux", "1", "Laptop", limit=1)
            assert await register_subscription_hwid(db, sid, "first", "Linux", "2", "Laptop", limit=1)
            assert not await register_subscription_hwid(db, sid, "other", limit=1)
            assert not await register_subscription_hwid(db, sid, "third", limit=1)
            assert await delete_subscription_hwid(db, sid, "first")
            assert await register_subscription_hwid(db, sid, "other", limit=1)
            assert await reset_subscription_hwids(db, sid) == 1

            rows = (await db.execute(
                select(subscription_device_events.c.event_type,
                       subscription_device_events.c.hwid,
                       subscription_device_events.c.payload)
                .order_by(subscription_device_events.c.created_at,
                          subscription_device_events.c.id)
            )).all()
            events = sorted(row.event_type for row in rows)
            assert events.count("device.added") == 2
            assert events.count("device.updated") == 1
            assert events.count("device.limit_reached") == 1
            assert events.count("device.removed") == 1
            assert events.count("device.reset") == 1
            assert len(triggered) == len(rows)
            limit = next(row for row in rows if row.event_type == "device.limit_reached")
            assert limit.hwid is None
            assert limit.payload["details"] == {"limit": 1}
            assert all("hwid" not in row.payload for row in rows)
    finally:
        await engine.dispose()
