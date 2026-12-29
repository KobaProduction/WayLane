"""Exercise the actual accounting stores and worker signals against an isolated database."""

import asyncio
from contextlib import aclosing
from datetime import UTC, datetime
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.blazecore_usage.adapters import SqlUsageStore
from app.nats import subscription_traffic as bus
from app.nats.message import MessageTopic
from app.routers import subscription_traffic_http as sse
from app.xray_traffic.adapters import SqlTrafficStore
from tests.database import isolated_engine
from tests.test_operator_catalog_http import VISIBLE, _app, _create_all, _seed

pytestmark = pytest.mark.asyncio


async def test_accounting_commits_signal_visible_subscriptions(monkeypatch):
    engine = isolated_engine()
    monkeypatch.setattr(sse, "_COALESCE", 0)
    monkeypatch.setattr(bus.router, "publish", AsyncMock())
    try:
        await _create_all(engine)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        actor, _, _ = await _seed(sessions)
        async with sessions() as db:
            scope = await sse._scope(db, actor, None)
            assert scope == actor.id
            async with aclosing(sse._events(None, None, None, scope)) as events:
                assert await anext(events) == "event: subscriptions.ready\ndata: {}\n\n"
                await _exercise_stores(db, events, scope)
        async with AsyncClient(transport=ASGITransport(app=_app(sessions, actor)), base_url="http://test") as client:
            response = await client.get("/api/subscriptions/traffic/events", params={"owner_id": actor.id + 1})
            assert response.status_code == 403
    finally:
        await engine.dispose()


async def _exercise_stores(db, events, scope):
    now = datetime.now(UTC)
    with bus.subscribe(scope) as own, bus.subscribe(scope + 1) as other, bus.subscribe(None) as all_owners:
        xray = SqlTrafficStore(db, "test")
        await xray.charge_usage(VISIBLE[0], 10, now)
        assert not own.is_set()
        await db.rollback()
        blaze = SqlUsageStore(db, "test", 1, "epoch")
        await blaze.charge(VISIBLE[0], 20, now)
        assert not own.is_set()
        await blaze.commit()
        assert own.is_set() and all_owners.is_set() and not other.is_set()
        own.clear()
        xray = SqlTrafficStore(db, "test")
        assert (await xray.charge_usage(VISIBLE[0], 30, now))[0] == 21
        await xray.commit()
        assert own.is_set() and not other.is_set()
        assert await asyncio.wait_for(anext(events), 2) == "event: subscriptions.traffic\ndata: {}\n\n"


async def test_worker_delivery_deduplicates_and_isolates_owners(monkeypatch):
    publish = AsyncMock()
    monkeypatch.setattr(bus.router, "publish", publish)
    await bus.traffic_committed(set())
    publish.assert_not_awaited()
    await bus.traffic_committed({7})
    topic, message = publish.await_args.args
    assert topic == MessageTopic.SUBSCRIPTION_TRAFFIC
    assert set(message) == {"owners", "origin"}
    with bus.subscribe(7) as owner, bus.subscribe(9) as other:
        await bus.receive_traffic(message)
        assert not owner.is_set()
        await bus.receive_traffic({**message, "origin": "other-worker"})
        assert owner.is_set() and not other.is_set()


async def test_stream_closes_on_scope_loss_even_when_idle(monkeypatch):
    monkeypatch.setattr(sse, "_REAUTHORIZE", 0)
    monkeypatch.setattr(sse, "_KEEPALIVE", 0)
    monkeypatch.setattr(sse, "_authorized", AsyncMock(return_value=False))
    stream = sse._events(None, None, None, 2)
    await anext(stream)
    with pytest.raises(StopAsyncIteration):
        await anext(stream)
    assert 2 not in bus._listeners
