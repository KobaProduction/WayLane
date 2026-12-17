from collections.abc import Iterator, Sequence
from datetime import UTC, datetime as dt
from typing import Literal
from uuid import UUID

from sqlalchemy import and_, case, cast, delete, false, func, or_, select, text, true, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import Select

from app.db.models import (
    Admin,
    Group,
    NextPlan,
    NodeSubscriptionUsage,
    Subscription,
    SubscriptionStatus,
    SubscriptionUsageResetLogs,
)
from app.models.subscription_models import BulkSubscription, BulkSubscriptionFilter, BulkSubscriptionsProxy

from .general import get_datetime_add_expression
from .subscription import _build_subscription_select_stmt, _explicit_uuids


class BulkSubscriptionUpdateConflict(ValueError):
    """A checked target changed before the conditional bulk update completed."""


def _bulk_user_target_filter(
    bulk_model: BulkSubscription, field: Literal["expire", "data_limit"], target_ids: Sequence[UUID] | None = None
):
    """Select exactly the finite values that the requested bulk adjustment can change."""
    selection = _create_final_filter(bulk_model) if target_ids is None else _explicit_uuids(Subscription.uuid, target_ids)
    if field == "expire":
        return and_(selection, Subscription.expire.isnot(None))
    conditions = [selection, Subscription.data_limit.isnot(None), Subscription.data_limit != 0]
    if bulk_model.amount < 0:
        conditions.append(Subscription.data_limit > -bulk_model.amount)
    return and_(*conditions)


async def get_bulk_user_limit_targets(
    db: AsyncSession, bulk_model: BulkSubscription, field: Literal["expire", "data_limit"], *, lock: bool = True
):
    """Read only IDs and values for limit validation, locking targets before a write."""
    column = Subscription.expire if field == "expire" else Subscription.data_limit
    stmt = select(Subscription.uuid, column).where(_bulk_user_target_filter(bulk_model, field))
    if lock:
        stmt = stmt.with_for_update(of=Subscription)
    result = await db.execute(stmt)
    return result.all()


def _bulk_final_value_bounds(value, minimum, maximum):
    """Constrain final values again in the write to protect against concurrent changes."""
    conditions = []
    if minimum is not None:
        conditions.append(value >= minimum)
    if maximum is not None:
        conditions.append(value <= maximum)
    return and_(*conditions) if conditions else true()


async def _check_bulk_update_count(db: AsyncSession, result, target_ids: Sequence[UUID] | None) -> None:
    """Roll back the whole batch if any validated target no longer meets the write guards."""
    if target_ids is not None and result.rowcount != len(target_ids):
        await db.rollback()
        raise BulkSubscriptionUpdateConflict("Selected users changed during the bulk update; retry the request")


def _bulk_user_reload_stmt(*, load_group_inbounds: bool = False) -> Select:
    """Reload bulk results with batched relationships and aggregate lifetime usage."""
    # Bulk SQL bypasses relationship collections; replace any cached memberships.
    return _build_subscription_select_stmt(
        load_admin_role=True,
        load_usage_logs=False,
        load_group_inbounds=load_group_inbounds,
        load_lifetime_used_traffic=True,
    ).execution_options(populate_existing=True)


def _chunked(ids: Sequence[UUID]) -> Iterator[Sequence[UUID]]:
    """Yield ids 5k at a time. asyncpg rejects statements with more than 32767 bind parameters, and these
    statements bind group IDs next to subscription UUIDs, so stay well below 10k."""
    for start in range(0, len(ids), 5_000):
        yield ids[start : start + 5_000]


async def _reload_subscriptions_with_inbounds(db: AsyncSession, subscription_uuids: Sequence[UUID]) -> list[Subscription]:
    """Reload technical subscriptions after bulk changes, eager-loading node inbounds."""
    subscriptions = []
    for chunk in _chunked(subscription_uuids):
        result = await db.execute(_bulk_user_reload_stmt(load_group_inbounds=True).where(Subscription.uuid.in_(chunk)))
        subscriptions += result.scalars().all()
    return subscriptions


async def reset_all_subscriptions_data_usage(
    db: AsyncSession,
    admin: Admin | None = None,
    *,
    clean_chart_data: bool = False,
):
    """
    Efficiently resets data usage for all users, or users under a specific admin if provided.

    This function performs a high-performance reset by executing bulk database operations
    rather than iterating over ORM-mapped objects, improving speed and reducing memory usage.

    Operations performed:
        - Sets `used_traffic` to 0 for all target users.
        - Sets `status` to `active` for all users, unless filtered by admin.
        - Deletes all related `SubscriptionUsageResetLogs` and `NextPlan` entries.
        - Deletes `NodeSubscriptionUsage` chart rows when `clean_chart_data` is enabled.

    Args:
        db (AsyncSession): The SQLAlchemy async session used for database operations.
        admin (Optional[Admin]): If provided, only resets data usage for users belonging to this admin.
                                 If None, resets usage for all users in the system.

    Notes:
        - All operations are executed in bulk for performance.
        - This function assumes proper foreign key constraints and cascading rules are in place.
        - The function commits changes at the end of the operation.
    """
    subscription_uuids = (
        select(Subscription.uuid).where(Subscription.admin_id == admin.id) if admin else select(Subscription.uuid)
    )

    reset_status = case(
        (Subscription.status == SubscriptionStatus.limited, SubscriptionStatus.active), else_=Subscription.status
    )
    reset_users = update(Subscription).values(used_traffic=0, status=reset_status)
    if admin:
        reset_users = reset_users.where(Subscription.admin_id == admin.id)
    await db.execute(reset_users)

    await db.execute(
        delete(SubscriptionUsageResetLogs).where(SubscriptionUsageResetLogs.subscription_uuid.in_(subscription_uuids))
    )
    if clean_chart_data:
        await db.execute(
            delete(NodeSubscriptionUsage).where(NodeSubscriptionUsage.subscription_uuid.in_(subscription_uuids))
        )
    await db.execute(delete(NextPlan).where(NextPlan.subscription_uuid.in_(subscription_uuids)))

    await db.commit()


async def disable_all_active_users(db: AsyncSession, admin: Admin | None = None):
    """
    Disable all active users or users under a specific admin.

    Args:
        db (AsyncSession): Database session.
        admin (Optional[Admin]): Admin to filter users by, if any.
    """
    query = update(Subscription).where(
        Subscription.status.in_((SubscriptionStatus.active, SubscriptionStatus.on_hold)),
        false(),
    )
    if admin:
        query = query.filter(Subscription.admin_id == admin.id)

    await db.execute(
        query.values(
            {Subscription.status: SubscriptionStatus.disabled, Subscription.last_status_change: dt.now(UTC)},
        )
    )

    await db.commit()
    await db.refresh(admin)


async def activate_all_disabled_users(db: AsyncSession, admin: Admin | None = None):
    """
    Activate all disabled users or users under a specific admin.

    Args:
        db (AsyncSession): Database session.
        admin (Optional[Admin]): Admin to filter users by, if any.
    """
    await db.execute(_return_disabled_users_to_hold(admin, dt.now(UTC)))
    await db.execute(
        _disabled_users_update(admin).values(
            {Subscription.status: SubscriptionStatus.active, Subscription.last_status_change: dt.now(UTC)},
        )
    )
    await db.commit()
    await db.refresh(admin)


def _disabled_users_update(admin: Admin | None, *conditions):
    query = update(Subscription).where(Subscription.status == SubscriptionStatus.disabled, *conditions, false())
    return query.where(Subscription.admin_id == admin.id) if admin else query


def _return_disabled_users_to_hold(admin: Admin | None, now: dt):
    # Back on hold: like an edit, it makes earlier traffic not count as coming online.
    return _disabled_users_update(
        admin, and_(Subscription.expire.is_(None), Subscription.on_hold_expire_duration.isnot(None))
    ).values(
        {
            Subscription.status: SubscriptionStatus.on_hold,
            Subscription.last_status_change: now,
            Subscription.edit_at: now,
        },
    )


async def count_bulk_expire_targets(db: AsyncSession, bulk_model: BulkSubscription) -> int:
    """Count finite expirations eligible for the requested adjustment."""
    return (
        await db.execute(select(func.count(Subscription.uuid)).where(_bulk_user_target_filter(bulk_model, "expire")))
    ).scalar_one_or_none() or 0


async def count_bulk_datalimit_targets(db: AsyncSession, bulk_model: BulkSubscription) -> int:
    """Count finite quotas eligible for the requested adjustment, including subtraction guards."""
    return (
        await db.execute(select(func.count(Subscription.uuid)).where(_bulk_user_target_filter(bulk_model, "data_limit")))
    ).scalar_one_or_none() or 0


async def count_bulk_proxy_targets(db: AsyncSession, bulk_model: BulkSubscriptionsProxy) -> int:
    final_filter = _create_final_filter(bulk_model)
    return (await db.execute(select(func.count(Subscription.uuid)).where(final_filter))).scalar_one_or_none() or 0


def _create_final_filter(bulk_model: BulkSubscriptionFilter, *, include_core_managed: bool = False):
    """Create a comprehensive SQLAlchemy filter condition from a bulk model."""
    conditions = _create_bulk_combined_filter(bulk_model)
    if include_core_managed:
        return conditions
    return and_(conditions, false())


def _create_bulk_combined_filter(bulk_model: BulkSubscriptionFilter):
    filters = []
    if bulk_model.subscriptions:
        filters.append(_explicit_uuids(Subscription.uuid, bulk_model.subscriptions))
    if other_conditions := _bulk_attribute_conditions(bulk_model):
        filters.append(and_(*other_conditions))
    if len(filters) > 1:
        return or_(*filters)
    return filters[0] if filters else true()


def _bulk_attribute_conditions(bulk_model: BulkSubscriptionFilter):
    conditions = []
    if bulk_model.status:
        conditions.append(Subscription.status.in_([item.value for item in bulk_model.status]))
    if bulk_model.expire_after:
        conditions.append(Subscription.expire >= bulk_model.expire_after)
    if bulk_model.expire_before:
        conditions.append(Subscription.expire <= bulk_model.expire_before)
    if bulk_model.admins:
        conditions.append(Subscription.admin_id.in_(list(bulk_model.admins)))
    if bulk_model.group_ids:
        conditions.append(Subscription.groups.any(Group.id.in_(bulk_model.group_ids)))
    return conditions


async def legacy_bulk_scope_contains_core_managed(db: AsyncSession, bulk_model: BulkSubscriptionFilter) -> bool:
    statement = (
        select(Subscription.uuid)
        .where(
            _create_final_filter(bulk_model, include_core_managed=True),
            true(),
        )
        .limit(1)
    )
    return (await db.execute(statement)).scalar_one_or_none() is not None


async def update_users_expire(
    db: AsyncSession,
    bulk_model: BulkSubscription,
    *,
    target_ids: Sequence[UUID] | None = None,
    minimum: dt | None = None,
    maximum: dt | None = None,
) -> tuple[list[Subscription], int] | tuple[list, int]:
    """
    Bulk update user expiration dates and return list of Subscription objects where status changed.
    """
    final_filter = _bulk_user_target_filter(bulk_model, "expire", target_ids)
    count = await _count_eligible_subscriptions(db, final_filter)
    new_expire = get_datetime_add_expression(db, Subscription.expire, bulk_model.amount)
    now = dt.now(UTC)
    cases = _expiration_status_cases(new_expire, now)
    bounds = _bulk_final_value_bounds(new_expire, minimum, maximum)
    users = await _apply_bulk_subscription_field(
        db, final_filter, bounds, {"expire": new_expire}, cases, target_ids
    )
    return users, count


def _expiration_status_cases(new_expire, now: dt):
    return (
        (and_(new_expire <= now, Subscription.status == SubscriptionStatus.active), SubscriptionStatus.expired),
        (and_(new_expire > now, Subscription.status == SubscriptionStatus.expired), SubscriptionStatus.active),
    )


async def update_users_datalimit(
    db: AsyncSession,
    bulk_model: BulkSubscription,
    *,
    target_ids: Sequence[UUID] | None = None,
    minimum: int | None = None,
    maximum: int | None = None,
) -> tuple[list[Subscription], int] | tuple[list, int]:
    """
    Bulk update user data limits and return list of Subscription objects where status changed.
    """
    final_filter = _bulk_user_target_filter(bulk_model, "data_limit", target_ids)
    count = await _count_eligible_subscriptions(db, final_filter)
    new_limit = Subscription.data_limit + bulk_model.amount
    cases = _quota_status_cases(new_limit)
    bounds = _bulk_final_value_bounds(new_limit, minimum, maximum)
    users = await _apply_bulk_subscription_field(
        db, final_filter, bounds, {"data_limit": new_limit}, cases, target_ids
    )
    return users, count


def _quota_status_cases(new_limit):
    no_quota_left = and_(new_limit <= Subscription.used_traffic, Subscription.status == SubscriptionStatus.active)
    quota_restored = and_(new_limit > Subscription.used_traffic, Subscription.status == SubscriptionStatus.limited)
    return (no_quota_left, SubscriptionStatus.limited), (quota_restored, SubscriptionStatus.active)


async def _count_eligible_subscriptions(db: AsyncSession, conditions) -> int:
    result = await db.execute(select(func.count(Subscription.uuid)).where(conditions))
    return result.scalar_one_or_none() or 0


async def _apply_bulk_subscription_field(
    db: AsyncSession, selection, bounds, values: dict, cases, target_ids: Sequence[UUID] | None
) -> list[Subscription]:
    # Capture affected IDs before writing; an unsuccessful guard rolls all changes back.
    changing = or_(*(predicate for predicate, _ in cases))
    previous = await db.execute(select(Subscription.uuid).where(and_(selection, changing)))
    changed_ids = [row[0] for row in previous.fetchall()]
    stmt = (
        update(Subscription)
        .where(selection, bounds)
        .values(**values, status=case(*cases, else_=Subscription.status))
    )
    result = await db.execute(stmt)
    await _check_bulk_update_count(db, result, target_ids)
    await db.commit()
    return await _reload_subscriptions_with_inbounds(db, changed_ids) if changed_ids else []


async def update_users_proxy_settings(
    db: AsyncSession, bulk_model: BulkSubscriptionsProxy
) -> tuple[list, int] | tuple[list[Subscription], int]:
    """
    Bulk update the `proxy_settings` JSON field for users and return updated rows.
    """
    final_filter = _create_final_filter(bulk_model)
    result = await db.execute(select(Subscription.uuid).where(final_filter))
    ids = result.scalars().all()
    count = len(ids)
    if not ids:
        return [], count

    expression = _proxy_settings_expression(db.bind.dialect.name, bulk_model)
    await db.execute(update(Subscription).where(final_filter).values(proxy_settings=expression))
    await db.commit()

    # Reload only captured targets, preserving the original selection order.
    users = await _reload_subscriptions_with_inbounds(db, ids)
    by_uuid = {user.uuid: user for user in users}
    return [by_uuid[uid] for uid in ids if uid in by_uuid], count


def _proxy_settings_expression(dialect: str, bulk_model: BulkSubscriptionsProxy):
    proxy_settings = Subscription.proxy_settings
    if dialect == "postgresql":
        proxy_settings = cast(proxy_settings, JSONB)
        if bulk_model.method is None:
            return proxy_settings
        return func.jsonb_set(
            proxy_settings, text("'{shadowsocks,method}'"), cast(f"{bulk_model.method.value}", JSONB), True
        )
    if bulk_model.method is None:
        return proxy_settings
    return func.json_set(proxy_settings, "$.shadowsocks.method", f"{bulk_model.method.value}")
