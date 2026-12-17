"""Subscription usage/statistics behavior that must survive the UUID API migration."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import delete, event, select

from app.db.crud.subscription import (
    get_subscription_by_uuid as get_db_subscription,
    get_subscriptions as get_db_subscriptions,
    update_subscriptions_status,
)
from app.db.models import Subscription, SubscriptionStatus, SubscriptionUsageResetLogs
from app.db.subscription_reconcile import subscription_reconcile_state
from app.models.subscription_models import SubscriptionListQuery
from tests.api import TestSession


@pytest.mark.parametrize("due_count", [1, 3])
def test_update_users_status_does_not_refresh_users_individually(due_count):
    due = {uuid4() for _ in range(due_count)}
    future, unbounded = uuid4(), uuid4()
    subscription_uuids = list(due | {future, unbounded})
    intent_revision = select(subscription_reconcile_state.c.requested_revision)
    statements: list[str] = []

    def record_statement(_, __, statement, *args):
        statements.append(statement)

    async def _update_status():
        async with TestSession() as session:
            now = datetime.now(UTC)
            for subscription_uuid in subscription_uuids:
                row = Subscription(uuid=subscription_uuid, status=SubscriptionStatus.active, used_traffic=9)
                if subscription_uuid != unbounded:
                    days = -1 if subscription_uuid in due else 1
                    row.expire = now + timedelta(days=days)
                session.add(row)
            await session.flush()
            session.add_all([
                SubscriptionUsageResetLogs(subscription_uuid=subscription_uuid, used_traffic_at_reset=11)
                for subscription_uuid in due
            ])
            await session.commit()
            try:
                before = await session.scalar(intent_revision) or 0
                rejected = await get_db_subscriptions(session, SubscriptionListQuery(uuids=[future, unbounded]))
                assert await update_subscriptions_status(session, rejected, SubscriptionStatus.expired) == []
                assert (await session.scalar(intent_revision) or 0) == before

                users = await get_db_subscriptions(session, SubscriptionListQuery(uuids=subscription_uuids))
                event.listen(session.bind.sync_engine, "before_cursor_execute", record_statement)
                try:
                    assert await update_subscriptions_status(session, [], SubscriptionStatus.expired) == []
                    assert statements == []
                    updated_users = await update_subscriptions_status(session, users, SubscriptionStatus.expired)
                finally:
                    event.remove(session.bind.sync_engine, "before_cursor_execute", record_statement)

                assert {user.uuid for user in updated_users} == due
                assert all(user.status == SubscriptionStatus.expired for user in updated_users)
                changed_at_values = {user.last_status_change for user in updated_users}
                assert None not in changed_at_values
                assert len(changed_at_values) == 1
                assert all("groups" in user.__dict__ for user in updated_users)
                assert {user.lifetime_used_traffic for user in updated_users} == {20}

                async with TestSession() as verification_session:
                    persisted_result = await verification_session.execute(
                        select(Subscription.uuid, Subscription.status, Subscription.last_status_change).where(
                            Subscription.uuid.in_(subscription_uuids)
                        )
                    )
                    persisted_rows = {row.uuid: row for row in persisted_result}
                    assert await verification_session.scalar(intent_revision) == before + 1
                    logs = (await verification_session.execute(
                        select(SubscriptionUsageResetLogs.subscription_uuid, SubscriptionUsageResetLogs.used_traffic_at_reset)
                        .where(SubscriptionUsageResetLogs.subscription_uuid.in_(subscription_uuids))
                    )).all()
                    assert dict(logs) == dict.fromkeys(due, 11)

                assert set(persisted_rows) == set(subscription_uuids)
                assert all(persisted_rows[uuid].status == SubscriptionStatus.expired for uuid in due)
                persisted_changed_at_values = {persisted_rows[uuid].last_status_change for uuid in due}
                assert None not in persisted_changed_at_values
                assert {stamp.replace(tzinfo=UTC) for stamp in persisted_changed_at_values} == changed_at_values
                for uuid in (future, unbounded):
                    assert persisted_rows[uuid].status == SubscriptionStatus.active
                    assert persisted_rows[uuid].last_status_change is None
            finally:
                await session.rollback()
                await session.execute(delete(SubscriptionUsageResetLogs).where(
                    SubscriptionUsageResetLogs.subscription_uuid.in_(subscription_uuids)
                ))
                await session.execute(delete(Subscription).where(Subscription.uuid.in_(subscription_uuids)))
                await session.commit()

    asyncio.run(_update_status())
    sql = [statement.lstrip().upper() for statement in statements]
    sql = [statement for statement in sql if statement != "BEGIN IMMEDIATE"]

    # One locked batch eligibility read, one batched relationship read, then
    # one bulk UPDATE and one durable watermark write for either batch size.
    assert len(sql) == 4
    assert sql[0].startswith("SELECT") and "CURRENT_TIMESTAMP" in sql[0]
    assert sql[1].startswith("SELECT") and "SUBSCRIPTIONS_GROUPS" in sql[1]
    assert sql[2].startswith("UPDATE SUBSCRIPTIONS")
    assert sql[3].startswith("INSERT INTO SUBSCRIPTION_RECONCILE_STATE")


@pytest.mark.asyncio
async def test_subscription_lifetime_usage_refresh_after_new_reset_log():
    subscription_uuid = uuid4()
    async with TestSession() as session:
        subscription = Subscription(uuid=subscription_uuid)
        session.add(subscription)
        await session.commit()
        subscription_uuid = subscription.uuid
    try:
        async with TestSession() as session:
            db_subscription = await get_db_subscription(
                session,
                subscription_uuid,
                load_admin=False,
                load_next_plan=False,
                load_usage_logs=False,
                load_groups=False,
                load_lifetime_used_traffic=True,
            )
            assert db_subscription is not None
            initial = db_subscription.lifetime_used_traffic
            session.add(SubscriptionUsageResetLogs(subscription_uuid=subscription_uuid, used_traffic_at_reset=23456))
            await session.commit()
            await session.refresh(db_subscription)
            await db_subscription.awaitable_attrs.usage_logs
            assert db_subscription.lifetime_used_traffic == initial + 23456
    finally:
        async with TestSession() as session:
            await session.execute(
                delete(SubscriptionUsageResetLogs).where(SubscriptionUsageResetLogs.subscription_uuid == subscription_uuid)
            )
            await session.execute(delete(Subscription).where(Subscription.uuid == subscription_uuid))
            await session.commit()
