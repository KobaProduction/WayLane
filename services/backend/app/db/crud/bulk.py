from datetime import UTC, datetime as dt

from sqlalchemy import and_, case, delete, false, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    Admin,
    NodeSubscriptionUsage,
    Subscription,
    SubscriptionStatus,
    SubscriptionUsageResetLogs,
)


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
        - Deletes all related `SubscriptionUsageResetLogs` entries.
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
