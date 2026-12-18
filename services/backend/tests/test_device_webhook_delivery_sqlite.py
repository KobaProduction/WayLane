from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base
from app.db.models import Subscription
from app.db.subscription_events import subscription_device_events
from app.device_webhook_delivery.adapters import runtime as device_webhook
from app.device_webhook_delivery.domain import SendOutcome


@pytest.mark.asyncio
@pytest.mark.parametrize("superseded", [False, True])
async def test_manual_delivery_bypasses_delay_but_cannot_overwrite_a_newer_attempt(tmp_path, monkeypatch, superseded):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'device-webhook.sqlite3'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    table = subscription_device_events
    subscription_uuid = uuid4()
    event_id = str(uuid4())
    due = datetime.now(UTC) + timedelta(hours=5)
    body = {"id": event_id, "type": "device.added", "subscription_uuid": str(subscription_uuid)}
    attempts = []

    @asynccontextmanager
    async def get_test_db():
        async with sessions() as db:
            yield db

    async def settings():
        return {"webhook_enabled": True, "webhook_url": "https://fixture.invalid"}

    async def fake_send(payload, config, _secret):
        assert payload == body and config.url == "https://fixture.invalid"
        # Separate DB session verifies the lease was durable before this fake send.
        async with sessions() as db:
            claimed = (await db.execute(select(table))).mappings().one()
            assert claimed["status"] == "sending" and claimed["attempts"] == 2
            assert claimed["delivery_token"] and claimed["next_attempt_at"] is None
            attempts.append(claimed["delivery_token"])
            if superseded:
                await db.execute(update(table).where(table.c.id == event_id).values(
                    status="sending", attempts=3, delivery_token="newer-fixture-lease",
                ))
                await db.commit()
        return SendOutcome(True, None)

    monkeypatch.setattr(device_webhook, "GetDB", get_test_db)
    monkeypatch.setattr(device_webhook, "load_device_settings", settings)
    monkeypatch.setattr(device_webhook, "_send_signed", fake_send)
    monkeypatch.setenv("WAYLANE_DEVICE_WEBHOOK_SECRET", "test-only-device-signing-secret-for-mocks")

    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            db.add(Subscription(uuid=subscription_uuid))
            await db.flush()
            await db.execute(insert(table).values(
                id=event_id, event_type="device.added", subscription_uuid=subscription_uuid, payload=body,
                status="failed", attempts=1, next_attempt_at=due,
            ))
            await db.commit()
        assert await device_webhook.retry_due_device_events() == {"selected": 0, "delivered": 0, "failed": 0}
        assert not attempts
        assert await device_webhook.retry_pending_events() == {
            "selected": 1, "delivered": int(not superseded), "failed": int(superseded),
        }
        assert len(attempts) == 1
        async with sessions() as db:
            current = (await db.execute(select(table))).mappings().one()
            if superseded:
                assert current["status"] == "sending" and current["attempts"] == 3
                assert current["delivery_token"] == "newer-fixture-lease" and current["delivered_at"] is None
            else:
                assert current["status"] == "delivered" and current["attempts"] == 2
                assert current["delivery_token"] is None and current["delivered_at"] is not None
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_restart_after_recipient_acceptance_reuses_durable_event_id(tmp_path, monkeypatch):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'device-recovery.sqlite3').as_posix()}"
    engine = create_async_engine(url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    clock = [datetime.now(UTC)]
    attempts = []
    accepted = set()

    @asynccontextmanager
    async def get_test_db():
        async with sessions() as db:
            yield db

    async def settings():
        return {"webhook_enabled": True, "webhook_url": "https://fixture.invalid"}

    async def accepting_send(payload, _config, _secret):
        event_id = payload["id"]
        attempts.append(event_id)
        if event_id not in accepted:
            accepted.add(event_id)
            raise ConnectionAbortedError("synthetic process exit before sender can commit its receipt")
        return SendOutcome(True, None)

    monkeypatch.setattr(device_webhook, "GetDB", get_test_db)
    monkeypatch.setattr(device_webhook, "load_device_settings", settings)
    monkeypatch.setattr(device_webhook, "_send_signed", accepting_send)
    monkeypatch.setattr(device_webhook, "_utc_now", lambda: clock[0])
    monkeypatch.setenv("WAYLANE_DEVICE_WEBHOOK_SECRET", "test-only-device-signing-secret-for-mocks")

    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            subscription = Subscription(uuid=uuid4())
            db.add(subscription)
            await db.flush()
            event_id = await device_webhook.enqueue_device_event(
                db, "device.added", subscription.uuid, "synthetic-hwid",
            )
            await db.commit()
        assert event_id
        with pytest.raises(ConnectionAbortedError):
            await device_webhook.deliver_device_event(event_id)
        async with sessions() as db:
            unconfirmed = (await db.execute(select(subscription_device_events))).mappings().one()
            assert unconfirmed["id"] == event_id and unconfirmed["status"] == "sending"
            assert unconfirmed["attempts"] == 1 and unconfirmed["delivered_at"] is None
            original_payload = unconfirmed["payload"]
        await engine.dispose()
        engine = create_async_engine(url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        assert (await device_webhook.retry_due_device_events())["selected"] == 0
        clock[0] += timedelta(seconds=16)
        assert await device_webhook.retry_due_device_events() == {"selected": 1, "delivered": 1, "failed": 0}
        assert attempts == [event_id, event_id]
        assert accepted == {event_id}
        async with sessions() as db:
            row = (await db.execute(select(subscription_device_events))).mappings().one()
            assert row["attempts"] == 2 and row["status"] == "delivered"
            assert row["id"] == event_id and row["payload"] == original_payload
            assert row["delivered_at"] is not None and row["delivery_token"] is None
        assert (await device_webhook.retry_due_device_events())["selected"] == 0
    finally:
        await engine.dispose()
