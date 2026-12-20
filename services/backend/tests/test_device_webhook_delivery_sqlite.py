from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base
from app.db.models import Subscription
from app.db.subscription_events import subscription_device_events
from app.device_webhook_delivery.adapters import SqlWebhookStore, SqlWebhookTransaction, runtime as device_webhook
from app.device_webhook_delivery.domain import SendOutcome
from app.models.settings import AdminSubscriptionSettings, DeviceEventSettings
from app.subscription.adapters.owner_settings import owner_settings, save_owner_settings, settings_version
from tests.support.owner_webhooks import webhook_owner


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
    monkeypatch.setattr(device_webhook, "_send_signed", fake_send)

    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            admin_id = await webhook_owner(db, monkeypatch)
            route = (await owner_settings(db, admin_id)).device_route
            db.add(Subscription(admin_id=admin_id, uuid=subscription_uuid))
            await db.flush()
            await db.execute(insert(table).values(
                admin_id=admin_id, device_route=route, id=event_id,
                event_type="device.added", subscription_uuid=subscription_uuid, payload=body,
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

    async def accepting_send(payload, _config, _secret):
        event_id = payload["id"]
        attempts.append(event_id)
        if event_id not in accepted:
            accepted.add(event_id)
            raise ConnectionAbortedError("synthetic process exit before sender can commit its receipt")
        return SendOutcome(True, None)

    monkeypatch.setattr(device_webhook, "GetDB", get_test_db)
    monkeypatch.setattr(device_webhook, "_send_signed", accepting_send)
    monkeypatch.setattr(device_webhook, "_utc_now", lambda: clock[0])

    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            admin_id = await webhook_owner(db, monkeypatch)
            subscription = Subscription(admin_id=admin_id, uuid=uuid4())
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


@pytest.mark.asyncio
async def test_device_events_never_switch_owner_or_destination(tmp_path, monkeypatch):
    from app.device_webhook_delivery.adapters import SqlWebhookTransaction
    from app.models.settings import AdminSubscriptionSettings, DeviceEventSettings
    from app.subscription.adapters.owner_settings import save_owner_settings

    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "scope.db"))
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            owner = await webhook_owner(db, monkeypatch)
            sub = Subscription(uuid=uuid4(), admin_id=owner)
            db.add(sub)
            await db.flush()
            event = await device_webhook.enqueue_device_event(db, "device.added", sub.uuid, "hw")
            await db.commit()
            assert (await SqlWebhookTransaction(db).settings(event)).enabled
            assert not await SqlWebhookTransaction(db, owner + 1).pending_events(5)
            sub.admin_id = None
            await db.commit()
            assert not (await SqlWebhookTransaction(db).settings(event)).enabled
            assert await device_webhook.enqueue_device_event(db, "device.added", sub.uuid, "hw") is None
            sub.admin_id = owner
            await db.execute(update(subscription_device_events).values(status="sending", delivery_token="old"))
            settings = AdminSubscriptionSettings(device_events=DeviceEventSettings(
                webhook_enabled=True, webhook_url="https://new.invalid",
            ))
            version = settings_version(owner, await owner_settings(db, owner))
            await save_owner_settings(
                db, owner, settings, None, private_allowed=False, expected_version=version,
            )
            row = (await db.execute(select(subscription_device_events))).one()
            assert row.status == "cancelled" and row.delivery_token is None
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("bulk", [False, True])
async def test_removing_admin_clears_signing_material_even_without_cascade(tmp_path, monkeypatch, bulk):
    from app.db.crud.admin import remove_admin, remove_admins
    from app.db.models import Admin
    from app.subscription.adapters.owner_settings import owner_settings

    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "cleanup.db"))
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            owner = await webhook_owner(db, monkeypatch)
            if bulk:
                await remove_admins(db, [owner])
            else:
                await remove_admin(db, await db.get(Admin, owner))
            assert await owner_settings(db, owner) is None
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_webhook_resolution_pins_validated_address(monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock

    import httpx

    from app.subscription.adapters.webhook_http import _destination

    resolve = AsyncMock(return_value=[(0, 0, 0, "", ("127.0.0.1", 443))])
    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", resolve)
    monkeypatch.delenv("WAYLANE_WEBHOOK_ALLOW_LOCAL_TEST", raising=False)
    endpoint = httpx.URL("https://webhook.invalid/check")
    with pytest.raises(ValueError):
        await _destination(endpoint, False)
    resolve.return_value = [(0, 0, 0, "", ("8.8.8.8", 443))]
    assert (await _destination(endpoint, False)).host == "8.8.8.8"


@pytest.mark.asyncio
async def test_late_event_cannot_follow_recipient_change(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'routes.sqlite3'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    sid = uuid4()
    table = subscription_device_events
    read_route = device_webhook.device_route

    async def switch_recipient(db, uuid):
        old = await read_route(db, uuid)
        async with sessions() as writer:
            for url in ("https://second.invalid", "https://fixture.invalid"):
                device = DeviceEventSettings(webhook_enabled=True, webhook_url=url)
                config = AdminSubscriptionSettings(device_events=device)
                version = settings_version(old.admin_id, await owner_settings(writer, old.admin_id))
                await save_owner_settings(
                    writer, old.admin_id, config, None, private_allowed=False, expected_version=version,
                )
        return old

    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            admin_id = await webhook_owner(db, monkeypatch)
            db.add(Subscription(admin_id=admin_id, uuid=sid))
            await db.commit()
            monkeypatch.setattr(device_webhook, "device_route", switch_recipient)
            event = await device_webhook.enqueue_device_event(db, "device.added", sid, "test")
            await db.commit()
        async with sessions() as db:
            tx = SqlWebhookTransaction(db)
            assert event and not (await tx.settings(event)).enabled
            assert not await tx.pending_events(10)
            assert not await tx.due_events(datetime.now(UTC), 10)
            await db.execute(update(table).values(status="exhausted"))
            await db.commit()
            assert not await SqlWebhookStore(sessions, admin_id).requeue(event)
            assert await tx.cancel_unroutable() == 1
            assert await db.scalar(select(table.c.status)) == "cancelled"
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_unavailable_key_yields_the_queue_to_another_owner(tmp_path, monkeypatch):
    from app.db.models import admin_subscription_settings

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'retry.db'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    delivered = []

    async def record(payload, config, secret):
        assert secret and config.url == "https://second.invalid"
        delivered.append(payload["id"])
        return SendOutcome(True, None)

    monkeypatch.setattr(device_webhook, "GetDB", sessions)
    monkeypatch.setattr(device_webhook, "_send_signed", record)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            for index, name in enumerate(("first", "second")):
                owner = await webhook_owner(db, monkeypatch, f"https://{name}.invalid")
                route = (await owner_settings(db, owner)).device_route
                uid = uuid4()
                db.add(Subscription(admin_id=owner, uuid=uid))
                await db.execute(insert(subscription_device_events).values(
                    admin_id=owner, device_route=route, id=name, event_type="device.added", subscription_uuid=uid,
                    payload={"id": name}, created_at=datetime(2026, 1, index + 1, tzinfo=UTC),
                ))
                if not index:
                    await db.execute(update(admin_subscription_settings).values(signing_key="unavailable"))
                await db.commit()
        assert (await device_webhook.retry_due_device_events(limit=1))["failed"] == 1
        assert (await device_webhook.retry_due_device_events(limit=1))["delivered"] == 1
        assert delivered == ["second"]
        async with sessions() as db:
            table = subscription_device_events
            row = (await db.execute(select(table).where(table.c.id == "first"))).one()
            assert row.last_error == "signing_key_unavailable" and row.next_attempt_at and row.attempts == 1
    finally:
        await engine.dispose()
