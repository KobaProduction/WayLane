"""Contract-level checks against WayLane's actual authenticated reset routes."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, func, select, update

from app.db import base
from app.db.models import Subscription, SubscriptionTrafficResetOperation, SubscriptionUsageResetLogs
from tests.api import IS_SQLITE, TestSession, client
from tests.api.helpers import auth_headers


@pytest.fixture
def isolated_application_sessions(monkeypatch):
    # TestClient and asyncio.run use independent event loops. PostgreSQL's
    # asyncpg connections cannot cross loops; reuse the suite's NullPool
    # session factory for internal GetDB() calls too.
    if not IS_SQLITE:
        monkeypatch.setattr(base, "SessionLocal", TestSession)


def test_keyed_traffic_reset_persists_receipt_and_preserves_new_usage(
    isolated_application_sessions, access_token, core_entitlement_headers, active_subscription_factory
):
    sid = UUID(active_subscription_factory()["uuid"])
    key = uuid4()
    route = f"/api/subscriptions/{sid}/traffic/resets/{key}"

    async def set_usage(value):
        async with TestSession() as db:
            await db.execute(update(Subscription).where(Subscription.uuid == sid).values(used_traffic=value))
            await db.commit()

    async def observed():
        async with TestSession() as db:
            usage = await db.scalar(select(Subscription.used_traffic).where(Subscription.uuid == sid))
            logs = await db.scalar(
                select(func.count())
                .select_from(SubscriptionUsageResetLogs)
                .where(SubscriptionUsageResetLogs.subscription_uuid == sid)
            )
            receipts = await db.scalar(
                select(func.count())
                .select_from(SubscriptionTrafficResetOperation)
                .where(SubscriptionTrafficResetOperation.subscription_uuid == sid)
            )
            return usage, logs, receipts

    asyncio.run(set_usage(100))
    assert client.put(route).status_code == 401
    assert client.put(route, headers=auth_headers(access_token)).status_code == 403
    assert asyncio.run(observed()) == (100, 0, 0)
    first = client.put(route, headers=core_entitlement_headers)
    assert first.status_code == 200, first.text
    assert asyncio.run(observed()) == (0, 1, 1)

    asyncio.run(set_usage(150))
    # Response loss: the exact same operation is replayed after new usage arrives.
    reply = client.put(route, headers=core_entitlement_headers)
    assert reply.status_code == 200, reply.text
    assert reply.json()["used_traffic"] == 150
    assert asyncio.run(observed()) == (150, 1, 1)

    # Audit-history cleanup must not remove the deduplication receipt.
    async def clear_logs():
        async with TestSession() as db:
            await db.execute(
                delete(SubscriptionUsageResetLogs).where(SubscriptionUsageResetLogs.subscription_uuid == sid)
            )
            await db.commit()

    asyncio.run(clear_logs())
    assert client.put(route, headers=core_entitlement_headers).status_code == 200
    assert asyncio.run(observed()) == (150, 0, 1)

    # Independent operations remain legitimate. PostgreSQL uses independent
    # connections and the real owner-row lock, not an in-process mutex.
    next_route = f"/api/subscriptions/{sid}/traffic/resets/{uuid4()}"
    if IS_SQLITE:
        replies = [client.put(next_route, headers=core_entitlement_headers) for _ in range(2)]
    else:
        with ThreadPoolExecutor(max_workers=2) as pool:
            replies = list(pool.map(lambda _: client.put(next_route, headers=core_entitlement_headers), range(2)))
    assert all(reply.status_code == 200 for reply in replies), [reply.text for reply in replies]
    assert asyncio.run(observed()) == (0, 1, 2)
