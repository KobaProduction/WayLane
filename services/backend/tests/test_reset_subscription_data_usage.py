"""Data-usage resets keep traffic recorded while they run, and the bulk reset costs the same few statements for any
number of users. Runs on TimescaleDB by default and on PostgreSQL/MySQL/MariaDB with TEST_FROM=github."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import DateTime, event, func, literal, select

from app.db.compiles_types import DateDiff
from app.db.crud.subscription import (
    bulk_reset_subscription_data_usage,
    get_subscription_by_uuid,
    get_subscriptions_to_reset_data_usage,
    refresh_and_load_subscription,
    reset_subscription_data_usage,
)
from app.db.models import (
    DataLimitResetStrategy,
    NodeSubscriptionUsage,
    NotificationReminder,
    ReminderType,
    Subscription,
    SubscriptionStatus,
    SubscriptionUsageResetLogs,
)
from app.models.proxy import ProxyTable
from tests.usage_fixtures import session_factory  # noqa: F401


def _user(label: str, **kwargs) -> Subscription:
    user = Subscription(uuid=uuid4(), proxy_settings=ProxyTable().dict(no_obj=True), **kwargs)
    user.created_at = datetime.now(UTC) - timedelta(days=40)
    return user


async def _lifetime(session_factory, subscription_uuid: int) -> tuple[int, int]:  # noqa: F811
    async with session_factory() as db:
        used = (
            await db.execute(select(Subscription.used_traffic).where(Subscription.uuid == subscription_uuid))
        ).scalar_one()
        logged = (
            await db.execute(
                select(func.coalesce(func.sum(SubscriptionUsageResetLogs.used_traffic_at_reset), 0)).where(
                    SubscriptionUsageResetLogs.subscription_uuid == subscription_uuid
                )
            )
        ).scalar_one()
    return int(used), int(logged)


@pytest.mark.asyncio
async def test_core_owned_subscriptions_never_auto_reset_data_usage(session_factory):  # noqa: F811
    """Local reset scheduler must not override VPN Core's traffic accounting."""
    async with session_factory() as db:
        subscription = _user(
            "daily",
            used_traffic=1_000,
            data_limit=10_000,
            data_limit_reset_strategy=DataLimitResetStrategy.day,
        )
        db.add(subscription)
        await db.commit()
        sid = subscription.uuid

    async with session_factory() as db:
        ready = await get_subscriptions_to_reset_data_usage(db)
        assert ready == []
        current = (await db.scalars(select(Subscription).where(Subscription.uuid == sid))).one()
        assert current.used_traffic == 1_000
        assert current.data_limit == 10_000


@pytest.mark.asyncio
async def test_single_reset_keeps_traffic_recorded_after_user_was_loaded(session_factory):  # noqa: F811
    async with session_factory() as db:
        db_user = _user("single", used_traffic=1_000, data_limit=10_000)
        db.add(db_user)
        await db.flush()
        await db.commit()
        subscription_uuid = db_user.uuid

    async with session_factory() as db:
        db_user = await get_subscription_by_uuid(db, subscription_uuid)
        # A separate committed WSS accounting transaction races with a reset
        # that has already loaded the subscription in this session.
        from sqlalchemy import update
        async with session_factory() as writer:
            await writer.execute(update(Subscription).where(Subscription.uuid == subscription_uuid).values(
                used_traffic=Subscription.used_traffic + 500))
            await writer.commit()
        db_user = await reset_subscription_data_usage(db, db_user)
        assert db_user.used_traffic == 0
        assert db_user.lifetime_used_traffic == 1_500

    assert await _lifetime(session_factory, subscription_uuid) == (0, 1_500)


@pytest.mark.asyncio
async def test_uncommitted_single_reset_leaves_the_loaded_user_consistent(session_factory):  # noqa: F811
    async with session_factory() as db:
        db_user = _user("limited", used_traffic=2_000, data_limit=1_000, status=SubscriptionStatus.limited)
        db.add(db_user)
        await db.flush()
        await db.commit()
        subscription_uuid = db_user.uuid

    async with session_factory() as db:
        db_user = await get_subscription_by_uuid(db, subscription_uuid)
        await reset_subscription_data_usage(db, db_user, commit=False)
        assert (db_user.used_traffic, db_user.status) == (0, SubscriptionStatus.active)
        await db.commit()

    assert await _lifetime(session_factory, subscription_uuid) == (0, 2_000)


async def _seed_reset_cases(db, prefix: str) -> list[int]:
    """One user per reset case; the same cases are seeded under two prefixes to compare two implementations."""
    cases = [
        {"used_traffic": 0, "status": SubscriptionStatus.active},
        {"used_traffic": 300, "data_limit": 1_000, "status": SubscriptionStatus.active},
        {"used_traffic": 1_500, "data_limit": 1_000, "status": SubscriptionStatus.limited},
        {"used_traffic": 700, "data_limit": 1_000, "status": SubscriptionStatus.disabled},
        {"used_traffic": 900, "data_limit": 1_000, "status": SubscriptionStatus.expired},
        {"used_traffic": 800, "status": SubscriptionStatus.on_hold},
        {"used_traffic": 2_000, "data_limit": 2_000, "status": SubscriptionStatus.limited},
    ]
    users = [_user(f"{prefix}{index}", **case) for index, case in enumerate(cases)]
    db.add_all(users)
    await db.flush()
    now = datetime.now(UTC).replace(microsecond=0)
    for index, user in enumerate(users):
        if index % 3 == 0:
            db.add(SubscriptionUsageResetLogs(subscription_uuid=user.uuid, used_traffic_at_reset=111 * (index + 1)))
        for threshold in (None, 0, 50, 80):
            db.add(NotificationReminder(subscription_uuid=user.uuid, type=ReminderType.data_usage, threshold=threshold))
        db.add(NotificationReminder(subscription_uuid=user.uuid, type=ReminderType.expiration_date, threshold=3))
        for bucket in range(index % 3):
            db.add(
                NodeSubscriptionUsage(
                    created_at=now - timedelta(minutes=10 * bucket),
                    subscription_uuid=user.uuid,
                    node_id=None,
                    used_traffic=5,
                )
            )
    await db.commit()
    return [user.uuid for user in users]


async def _reset_state(db, subscription_uuids: list[int]) -> list[tuple]:
    """Everything a reset touches, keyed by the user's case index instead of its id."""
    index_of = {subscription_uuid: index for index, subscription_uuid in enumerate(subscription_uuids)}
    users = (
        await db.execute(
            select(Subscription.uuid, Subscription.used_traffic, Subscription.status, Subscription.data_limit).where(
                Subscription.uuid.in_(subscription_uuids)
            )
        )
    ).all()
    logs = (
        await db.execute(
            select(
                SubscriptionUsageResetLogs.subscription_uuid, SubscriptionUsageResetLogs.used_traffic_at_reset
            ).where(SubscriptionUsageResetLogs.subscription_uuid.in_(subscription_uuids))
        )
    ).all()
    reminders = (
        await db.execute(
            select(
                NotificationReminder.subscription_uuid, NotificationReminder.type, NotificationReminder.threshold
            ).where(NotificationReminder.subscription_uuid.in_(subscription_uuids))
        )
    ).all()
    usages = (
        await db.execute(
            select(NodeSubscriptionUsage.subscription_uuid).where(
                NodeSubscriptionUsage.subscription_uuid.in_(subscription_uuids)
            )
        )
    ).all()
    return [
        sorted((index_of[row.uuid], row.used_traffic, row.status, row.data_limit) for row in users),
        sorted((index_of[row.subscription_uuid], row.used_traffic_at_reset) for row in logs),
        sorted(
            (index_of[row.subscription_uuid], row.type, -1 if row.threshold is None else row.threshold)
            for row in reminders
        ),
        sorted(index_of[row.subscription_uuid] for row in usages),
    ]


async def _per_user_reset(db, users: list[Subscription], *, clean_chart_data: bool) -> list[Subscription]:
    """The per-user reset that bulk_reset_subscription_data_usage ran before it became set-based (reference only)."""
    for db_user in users:
        db.add(SubscriptionUsageResetLogs(subscription_uuid=db_user.uuid, used_traffic_at_reset=db_user.used_traffic))
        db_user.used_traffic = 0
        await db.execute(
            NotificationReminder.__table__.delete().where(
                NotificationReminder.subscription_uuid == db_user.uuid,
                NotificationReminder.type == ReminderType.data_usage,
                NotificationReminder.threshold > 0,
            )
        )
        if clean_chart_data:
            await db.execute(
                NodeSubscriptionUsage.__table__.delete().where(NodeSubscriptionUsage.subscription_uuid == db_user.uuid)
            )
        if db_user.status == SubscriptionStatus.limited:
            db_user.status = SubscriptionStatus.active
    await db.commit()
    for db_user in users:
        await refresh_and_load_subscription(db, db_user, load_admin_role=True)
    return users


def _returned_state(users: list[Subscription], subscription_uuids: list[int]) -> list[tuple]:
    index_of = {subscription_uuid: index for index, subscription_uuid in enumerate(subscription_uuids)}
    return sorted(
        (index_of[user.uuid], user.used_traffic, user.status, user.lifetime_used_traffic)
        for user in users
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("clean_chart_data", [False, True])
async def test_bulk_reset_matches_the_per_user_reset(session_factory, clean_chart_data):  # noqa: F811
    async with session_factory() as db:
        reference_ids = await _seed_reset_cases(db, "reference")
        bulk_ids = await _seed_reset_cases(db, "bulk")

    async with session_factory() as db:
        reference_users = [await get_subscription_by_uuid(db, subscription_uuid) for subscription_uuid in reference_ids]
        reference_returned = _returned_state(
            await _per_user_reset(db, reference_users, clean_chart_data=clean_chart_data), reference_ids
        )
    async with session_factory() as db:
        bulk_users = [
            await get_subscription_by_uuid(db, subscription_uuid, load_usage_logs=False)
            for subscription_uuid in bulk_ids
        ]
        bulk_returned = _returned_state(
            await bulk_reset_subscription_data_usage(db, bulk_users, clean_chart_data=clean_chart_data), bulk_ids
        )

    async with session_factory() as db:
        reference_state = await _reset_state(db, reference_ids)
        bulk_state = await _reset_state(db, bulk_ids)

    assert bulk_state == reference_state
    assert bulk_returned == reference_returned
    # Sanity: the cases cover status flips and reminder cleanup
    assert [status for _, _, status, _ in bulk_state[0]].count(SubscriptionStatus.active) == 4
    assert {threshold for *_, threshold in bulk_state[2]} == {-1, 0, 3}


@pytest.mark.asyncio
async def test_bulk_reset_statement_count_does_not_grow_with_users(session_factory):  # noqa: F811
    async def statements_for(count: int, prefix: str) -> int:
        async with session_factory() as db:
            users = [
                _user(f"{prefix}{index}", used_traffic=10, data_limit=5, status=SubscriptionStatus.limited)
                for index in range(count)
            ]
            db.add_all(users)
            await db.flush()
            for user in users:
                db.add(SubscriptionUsageResetLogs(subscription_uuid=user.uuid, used_traffic_at_reset=1))
                db.add(NotificationReminder(subscription_uuid=user.uuid, type=ReminderType.data_usage, threshold=80))
            await db.commit()
            subscription_uuids = [user.uuid for user in users]

        async with session_factory() as db:
            users = [
                await get_subscription_by_uuid(db, subscription_uuid, load_usage_logs=False)
                for subscription_uuid in subscription_uuids
            ]
            statements = []
            sync_engine = db.bind.sync_engine

            def count(_conn, _cursor, statement, *_args):
                statements.append(statement)

            event.listen(sync_engine, "before_cursor_execute", count)
            try:
                reset_users = await bulk_reset_subscription_data_usage(db, users, clean_chart_data=True)
            finally:
                event.remove(sync_engine, "before_cursor_execute", count)
            assert {user.status for user in reset_users} == {SubscriptionStatus.active}
            assert {user.lifetime_used_traffic for user in reset_users} == {11}
        return len(statements)

    few = await statements_for(3, "few")
    many = await statements_for(40, "many")
    assert many == few, f"{few} statements for 3 users, {many} for 40"


@pytest.mark.asyncio
async def test_reset_cycle_length_is_elapsed_time_on_every_database(session_factory):  # noqa: F811
    def at(*args):
        return literal(datetime(*args), DateTime())

    async with session_factory() as db:
        across_midnight, within_one_date = (
            await db.execute(
                select(
                    DateDiff(at(2026, 10, 22, 0, 0, 5), at(2026, 10, 21, 23, 59, 55)),
                    DateDiff(at(2026, 10, 22, 23, 59, 0), at(2026, 10, 22, 0, 1, 0)),
                )
            )
        ).one()
    # A daily cycle is due after 1 day: 10 seconds across midnight are not a day, 23h58m on one date almost are
    assert float(across_midnight) < 0.001
    assert 0.99 < float(within_one_date) < 1
