from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID, uuid4

from sqlalchemy import (
    Row,
    String,
    and_,
    bindparam,
    case,
    delete,
    desc,
    false,
    func,
    insert,
    literal,
    not_,
    or_,
    select,
    update,
)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload, load_only, selectinload, with_expression
from sqlalchemy.orm.attributes import set_committed_value
from sqlalchemy.sql import Select
from sqlalchemy.sql.elements import ColumnElement
from sqlalchemy.sql.functions import coalesce

from app.db.base import begin_immediate_if_sqlite
from app.db.compiles_types import DateDiff
from app.db.models import (
    Admin,
    AdminStatus,
    DataLimitResetStrategy,
    Group,
    NextPlan,
    Node,
    NodeSubscriptionUsage,
    NotificationReminder,
    ProxyInbound,
    ReminderType,
    Subscription,
    SubscriptionHWID,
    SubscriptionStatus,
    SubscriptionStatusCreate,
    SubscriptionTrafficResetOperation,
    SubscriptionUpdate,
    SubscriptionUsageResetLogs,
    inbounds_groups_association,
    subscriptions_groups_association,
)
from app.db.subscription_reconcile import commit_with_reconcile_intent, mark_reconcile_intent
from app.models.proxy import ProxyTable
from app.models.stats import (
    Period,
    SubscriptionCountMetric,
    SubscriptionCountMetricStat,
    SubscriptionCountMetricStatsList,
    SubscriptionUsageStat,
    SubscriptionUsageStatsList,
    validate_user_count_metric_scope,
)
from app.models.subscription_models import (
    ExpiredSubscriptionsQuery,
    SubscriptionCreate,
    SubscriptionListQuery,
    SubscriptionModify,
    SubscriptionNotificationResponse,
    SubscriptionSimpleListQuery,
    SubscriptionSimpleSortField,
    SubscriptionSimpleSortOption,
    SubscriptionSortField,
    SubscriptionSortOption,
)
from app.models.validators import MAX_ON_HOLD_EXPIRE_DURATION_SECONDS
from app.subscription.application.expiry_cleanup import delete_due_subscriptions
from app.subscription.domain.account import enabled_status
from app.subscription.domain.account_edits import expiry_edit, quota_edit
from app.subscription.domain.expiry_cleanup import ExpiryCandidate
from app.subscription_update_history.adapters.runtime import flush_user_sub_updates, queue_user_sub_update
from config import user_cleanup_settings

from .general import (
    _build_trunc_expression,
    attach_timezone_to_period_start,
    build_json_proxy_settings_search_condition,
    get_complete_period_start_for_filter,
    to_utc_for_filter,
)
from .group import get_groups_by_ids
from .wireguard import (
    ensure_wireguard_subnet_pools,
    release_allocations_by_subscription_uuids,
    release_users_allocations,
    sync_user_allocations,
    tags_from_groups,
)

_ONLINE_USERS_WINDOW = timedelta(minutes=2)


def _review_subscription_select_stmt(*, load_groups: bool = True) -> Select:
    """Load relations needed for status review jobs without materializing usage logs."""
    return _build_subscription_select_stmt(
        load_admin=True,
        load_admin_role=True,
        load_next_plan=True,
        load_usage_logs=False,
        load_groups=load_groups,
        load_lifetime_used_traffic=True,
    )


def _subscription_reset_traffic_subquery():
    return (
        select(func.coalesce(func.sum(SubscriptionUsageResetLogs.used_traffic_at_reset), 0))
        .where(SubscriptionUsageResetLogs.subscription_uuid == Subscription.uuid)
        .correlate(Subscription)
        .scalar_subquery()
    )


def _snapshot_reseted_usage(users: list[Subscription]) -> dict[UUID, int]:
    """Keep the already-loaded lifetime aggregate across bulk UPDATEs."""
    return {user.uuid: int(user.reseted_usage) for user in users}


def _restore_reseted_usage(users: list[Subscription], reseted_usage: dict[UUID, int]) -> None:
    for user in users:
        if user.uuid in reseted_usage:
            user.__dict__["_reseted_usage_query"] = reseted_usage[user.uuid]


def _safe_on_hold_expire_duration(duration: int | None) -> int | None:
    if duration is None or duration <= 0:
        return None
    return min(duration, MAX_ON_HOLD_EXPIRE_DURATION_SECONDS)


def _resolve_enabled_subscription_status(user: Subscription) -> SubscriptionStatus:
    return SubscriptionStatus(enabled_status(
        now=datetime.now(UTC), expires=user.expire, quota=user.data_limit, used=user.used_traffic,
        hold_seconds=user.on_hold_expire_duration,
    ))


def _explicit_uuids(column, uuids: Sequence[UUID]):
    """Bound UUID filter that does not exhaust asyncpg's parameter limit."""
    return column.in_(bindparam(None, list(uuids), expanding=True, literal_execute=True))


def _build_subscription_select_stmt(
    *,
    load_admin: bool = True,
    load_admin_role: bool = False,
    load_next_plan: bool = True,
    load_usage_logs: bool = True,
    load_groups: bool = True,
    join_groups: bool = False,
    load_group_inbounds: bool = False,
    load_lifetime_used_traffic: bool = False,
) -> Select:
    """Build a subscription select statement with eager-load options."""
    options = []
    if load_admin:
        options.append(_subscription_admin_loader(load_admin_role))
    if load_next_plan:
        options.append(joinedload(Subscription.next_plan))
    if load_usage_logs:
        options.append(selectinload(Subscription.usage_logs))
    if load_groups:
        options.append(_subscription_group_loader(join_groups, load_group_inbounds))
    if load_lifetime_used_traffic:
        options.append(with_expression(Subscription._reseted_usage_query, _subscription_reset_traffic_subquery()))
    return select(Subscription).options(*options)


def _subscription_admin_loader(load_role: bool):
    loader = joinedload(Subscription.admin)
    return loader.selectinload(Admin.role) if load_role else loader


def _subscription_group_loader(join: bool, load_inbounds: bool):
    if join:
        return joinedload(Subscription.groups)
    loader = selectinload(Subscription.groups)
    return loader.selectinload(Group.inbounds) if load_inbounds else loader


async def load_subscription_attrs(
    user: Subscription,
    *,
    load_admin: bool = True,
    load_admin_role: bool = False,
    load_next_plan: bool = True,
    load_usage_logs: bool = True,
    load_groups: bool = True,
):
    if load_admin:
        await user.awaitable_attrs.admin
        if load_admin_role and user.admin is not None:
            await user.admin.awaitable_attrs.role
    if load_next_plan:
        await user.awaitable_attrs.next_plan
    if load_usage_logs:
        await user.awaitable_attrs.usage_logs
    if load_groups:
        await user.awaitable_attrs.groups


async def refresh_and_load_subscription(
    db: AsyncSession,
    user: Subscription,
    *,
    load_admin: bool = True,
    load_admin_role: bool = False,
    load_next_plan: bool = True,
    load_usage_logs: bool = True,
    load_groups: bool = True,
):
    await db.refresh(user)
    await load_subscription_attrs(
        user,
        load_admin=load_admin,
        load_admin_role=load_admin_role,
        load_next_plan=load_next_plan,
        load_usage_logs=load_usage_logs,
        load_groups=load_groups,
    )


async def get_subscription_by_uuid(
    db: AsyncSession,
    subscription_uuid: UUID,
    *,
    load_admin: bool = True,
    load_admin_role: bool = False,
    load_next_plan: bool = True,
    load_usage_logs: bool = True,
    load_groups: bool = True,
    join_groups: bool = False,
    load_lifetime_used_traffic: bool = False,
    admin_id: int | None = None,
) -> Subscription | None:
    """
    Retrieves a subscription by its canonical UUID.

    Args:
        db (AsyncSession): Database session.
        subscription_uuid (UUID): Canonical subscription UUIDv4.
        admin_id: If provided, only return the user if they belong to this admin.

    Returns:
        Optional[Subscription]: The user object if found, else None.
    """
    stmt = _build_subscription_select_stmt(
        load_admin=load_admin,
        load_admin_role=load_admin_role,
        load_next_plan=load_next_plan,
        load_usage_logs=load_usage_logs,
        load_groups=load_groups,
        join_groups=join_groups,
        load_lifetime_used_traffic=load_lifetime_used_traffic,
    ).where(Subscription.uuid == subscription_uuid)

    if admin_id is not None:
        stmt = stmt.where(Subscription.admin_id == admin_id)

    return (await db.execute(stmt)).unique().scalar_one_or_none()


async def get_wireguard_subscription_node_identity(
    db: AsyncSession,
    subscription_uuid: UUID,
    *,
    load_admin_role: bool = True,
    admin_id: int | None = None,
) -> Subscription | None:
    """Load only the ORM state required to render a WireGuard subscription."""
    stmt = _build_subscription_select_stmt(
        load_admin=True,
        load_admin_role=load_admin_role,
        load_next_plan=False,
        load_usage_logs=False,
        load_groups=False,
        load_lifetime_used_traffic=False,
    ).where(Subscription.uuid == subscription_uuid)
    if admin_id is not None:
        stmt = stmt.where(Subscription.admin_id == admin_id)

    user = (await db.execute(stmt)).unique().scalar_one_or_none()
    if user is None:
        return None

    user.__dict__["_wireguard_inbounds"] = list((await db.execute(_wireguard_inbound_tags(subscription_uuid))).scalars().all())
    return user


def _wireguard_inbound_tags(subscription_uuid: UUID) -> Select:
    return (
        select(ProxyInbound.tag)
        .select_from(subscriptions_groups_association)
        .join(Group, subscriptions_groups_association.c.groups_id == Group.id)
        .join(inbounds_groups_association, Group.id == inbounds_groups_association.c.group_id)
        .join(ProxyInbound, inbounds_groups_association.c.inbound_id == ProxyInbound.id)
        .where(subscriptions_groups_association.c.subscription_uuid == subscription_uuid, Group.is_disabled.is_(False))
        .distinct()
    )


async def get_subscription_lifetime_used_traffic(db: AsyncSession, subscription_uuid: UUID) -> int:
    stmt = (
        select(
            func.coalesce(func.sum(SubscriptionUsageResetLogs.used_traffic_at_reset), 0)
            + func.coalesce(Subscription.used_traffic, 0)
        )
        .select_from(Subscription)
        .outerjoin(SubscriptionUsageResetLogs, SubscriptionUsageResetLogs.subscription_uuid == Subscription.uuid)
        .where(Subscription.uuid == subscription_uuid)
        .group_by(Subscription.uuid)
    )
    result = await db.execute(stmt)
    value = result.scalar_one_or_none()
    return int(value or 0)


async def get_existing_subscription_uuids(db: AsyncSession, uuids: Sequence[UUID]) -> set[UUID]:
    """Read the canonical UUIDs already allocated to a subscription."""
    if not uuids:
        return set()
    return set((await db.scalars(select(Subscription.uuid).where(Subscription.uuid.in_(uuids)))).all())


async def get_subscriptions_with_proxy_settings(
    db: AsyncSession,
    *,
    exclude_subscription_uuid: UUID | None = None,
) -> list[Subscription]:
    """
    Retrieve users for proxy-settings related operations without eager-loading relations.
    """
    stmt = select(Subscription)
    if exclude_subscription_uuid is not None:
        stmt = stmt.where(Subscription.uuid != exclude_subscription_uuid)

    result = await db.execute(stmt)
    return list(result.scalars().all())


def _subscription_hwid_count_subquery():
    return (
        select(func.count(SubscriptionHWID.id))
        .where(SubscriptionHWID.subscription_uuid == Subscription.uuid)
        .correlate(Subscription)
        .scalar_subquery()
    )


async def get_admin_subscriptions_for_node_sync(
    db: AsyncSession,
    admin_id: int,
    *,
    statuses: Sequence[SubscriptionStatus] | None = None,
) -> list[Subscription]:
    """Load an admin's users for node dispatch, without response-only fields or history."""
    return await _get_subscriptions_for_node_sync(db, Subscription.admin_id == admin_id, statuses=statuses)


async def get_role_subscriptions_for_node_sync(
    db: AsyncSession,
    role_id: int,
    admin_statuses: Sequence[AdminStatus],
    *,
    after_subscription_uuid: UUID | None = None,
    limit: int = 500,
) -> list[Subscription]:
    """Load one UUID-ordered batch of Core-authorized subscriptions of affected admins."""
    admin_ids = select(Admin.id).where(Admin.role_id == role_id, Admin.status.in_(admin_statuses))
    return await _get_subscriptions_for_node_sync(
        db,
        Subscription.admin_id.in_(admin_ids),
        statuses=[SubscriptionStatus.active, SubscriptionStatus.on_hold],
        after_subscription_uuid=after_subscription_uuid,
        limit=limit,
    )


async def _get_subscriptions_for_node_sync(
    db: AsyncSession,
    admin_filter: ColumnElement[bool],
    *,
    statuses: Sequence[SubscriptionStatus] | None = None,
    after_subscription_uuid: UUID | None = None,
    limit: int | None = None,
) -> list[Subscription]:
    """Load node-dispatch state, optionally as a UUID-ordered page."""
    stmt = _node_subscription_select(admin_filter)
    if statuses is not None:
        stmt = stmt.where(Subscription.status.in_(statuses))
    if limit is not None:
        # A null cursor starts from the first UUID on SQLite and PostgreSQL.
        if after_subscription_uuid is not None:
            stmt = stmt.where(Subscription.uuid > after_subscription_uuid)
        stmt = stmt.order_by(Subscription.uuid).limit(limit)
    return list((await db.scalars(stmt)).all())


def _node_subscription_select(admin_filter: ColumnElement[bool]) -> Select:
    return (
        select(Subscription)
        .where(admin_filter)
        .options(
            load_only(
                Subscription.uuid, Subscription.admin_id, Subscription.status, Subscription.entitlement,
                Subscription.proxy_settings,
            ),
            joinedload(Subscription.admin).joinedload(Admin.role),
            selectinload(Subscription.groups).selectinload(Group.inbounds),
        )
    )


_SUBSCRIPTION_SORT_COLUMNS = {
    SubscriptionSortField.uuid: Subscription.uuid,
    SubscriptionSortField.used_traffic: Subscription.used_traffic,
    SubscriptionSortField.data_limit: Subscription.data_limit,
    SubscriptionSortField.expire: Subscription.expire,
    SubscriptionSortField.created_at: Subscription.created_at,
}
_SUBSCRIPTION_NULLABLE_SORT_COLUMNS = {
    SubscriptionSortField.edit_at: Subscription.edit_at,
    SubscriptionSortField.online_at: Subscription.online_at,
}


def _build_subscription_sort_clause(sort_option: SubscriptionSortOption):
    descending = sort_option.value.startswith("-")
    if sort_option.field == SubscriptionSortField.hwid_count:
        count = _subscription_hwid_count_subquery()
        return count.desc() if descending else count.asc()
    if sort_option.field in _SUBSCRIPTION_SORT_COLUMNS:
        column = _SUBSCRIPTION_SORT_COLUMNS[sort_option.field]
        return column.desc() if descending else column.asc()
    column = _SUBSCRIPTION_NULLABLE_SORT_COLUMNS[sort_option.field]
    return (case((column.is_(None), 1), else_=0).asc(), column.desc() if descending else column.asc())


def _build_subscription_simple_sort_clause(sort_option: SubscriptionSimpleSortOption):
    field_map = {
        SubscriptionSimpleSortField.uuid: Subscription.uuid,
        SubscriptionSimpleSortField.uuid: Subscription.uuid,
    }
    column = field_map[sort_option.field]
    return column.desc() if sort_option.value.startswith("-") else column.asc()


def _build_subscription_sort_clauses(sort_options: list[SubscriptionSortOption]) -> list[ColumnElement]:
    clauses = []
    for sort_option in sort_options:
        clause = _build_subscription_sort_clause(sort_option)
        if isinstance(clause, tuple):
            clauses.extend(clause)
        else:
            clauses.append(clause)

    if sort_options:
        # Keep offset pagination deterministic when multiple users share the
        # same value for the requested sort field. Matching the last direction
        # also lets the default created_at sort use (created_at, id) directly.
        last_sort_descending = sort_options[-1].value.startswith("-")
        clauses.append(Subscription.uuid.desc() if last_sort_descending else Subscription.uuid.asc())

    return clauses


def _build_subscription_count_stmt(stmt: Select) -> Select:
    """Count filtered users without carrying page ordering or wide user rows."""
    return stmt.with_only_columns(func.count(Subscription.uuid)).order_by(None)


async def get_subscriptions(
    db: AsyncSession,
    query: SubscriptionListQuery,
    admin: Admin | None = None,
    return_with_count: bool = False,
    load_admin_role: bool = False,
    load_usage_logs: bool = True,
    load_lifetime_used_traffic: bool = False,
    load_group_inbounds: bool = False,
    load_hwid_count: bool = False,
) -> list[Subscription] | tuple[list[Subscription], int]:
    """Read one filtered subscription page with optional lifetime usage and its complete count."""
    stmt = _subscription_page_loads(
        load_admin_role=load_admin_role, load_usage_logs=load_usage_logs, load_group_inbounds=load_group_inbounds,
        load_lifetime_used_traffic=load_lifetime_used_traffic, load_hwid_count=load_hwid_count,
    )
    if query.owner or query.admin_ids:
        stmt = stmt.join(Subscription.admin)
    filters = _subscription_page_filters(db, query, admin)
    if filters:
        stmt = stmt.where(and_(*filters))
    if query.sort:
        stmt = stmt.order_by(*_build_subscription_sort_clauses(query.sort))
    total = (await db.execute(_build_subscription_count_stmt(stmt))).scalar() if return_with_count else None
    users = list((await db.execute(_subscription_page_window(stmt, query))).unique().scalars().all())
    return (users, total) if return_with_count else users


def _subscription_page_loads(
    *, load_admin_role: bool, load_usage_logs: bool, load_group_inbounds: bool,
    load_lifetime_used_traffic: bool, load_hwid_count: bool,
) -> Select:
    admin, groups = selectinload(Subscription.admin), selectinload(Subscription.groups)
    if load_admin_role:
        admin = admin.selectinload(Admin.role)
    if load_group_inbounds:
        groups = groups.selectinload(Group.inbounds)
    options = [admin, selectinload(Subscription.next_plan), groups]
    if load_usage_logs:
        options.append(selectinload(Subscription.usage_logs))
    if load_lifetime_used_traffic:
        options.append(with_expression(Subscription._reseted_usage_query, _subscription_reset_traffic_subquery()))
    stmt = select(Subscription).options(*options)
    if load_lifetime_used_traffic:
        stmt = stmt.execution_options(populate_existing=True)
    if load_hwid_count:
        stmt = stmt.options(with_expression(Subscription.hwid_count, _subscription_hwid_count_subquery()))
    return stmt


def _subscription_page_filters(db: AsyncSession, query: SubscriptionListQuery, admin: Admin | None) -> list:
    base = _subscription_identity_filters(query, admin)
    return [
        *base, *_subscription_quota_filters(query), *_subscription_expiry_filters(query),
        *_subscription_activity_filters(query), *_subscription_host_filters(db, query),
    ]


def _subscription_identity_filters(query: SubscriptionListQuery, admin: Admin | None) -> list:
    clauses = []
    if query.uuids:
        clauses.append(_explicit_uuids(Subscription.uuid, query.uuids))
    if query.search:
        term = f"%{query.search}%"
        clauses.append(or_(Subscription.uuid.cast(String).ilike(term), Subscription.note.ilike(term)))
    if query.status:
        clauses.append(_matches_selection(Subscription.status, query.status))
    if admin:
        clauses.append(Subscription.admin_id == admin.id)
    if query.owner:
        clauses.append(Admin.username.in_(query.owner))
    if query.admin_ids:
        clauses.append(Admin.id.in_(query.admin_ids))
    return clauses


def _matches_selection(column, value):
    return column.in_(value) if isinstance(value, list) else column == value


def _subscription_quota_filters(query: SubscriptionListQuery) -> list:
    clauses = []
    if query.data_limit_reset_strategy:
        clauses.append(_matches_selection(Subscription.data_limit_reset_strategy, query.data_limit_reset_strategy))
    if query.no_data_limit:
        return [*clauses, or_(Subscription.data_limit.is_(None), Subscription.data_limit == 0)]
    positive = and_(Subscription.data_limit.is_not(None), Subscription.data_limit > 0)
    if query.data_limit_min is not None:
        clauses.append(and_(positive, Subscription.data_limit >= query.data_limit_min))
    if query.data_limit_max is not None:
        clauses.append(and_(positive, Subscription.data_limit <= query.data_limit_max))
    return clauses


def _subscription_expiry_filters(query: SubscriptionListQuery) -> list:
    if query.no_expire:
        return [and_(Subscription.expire.is_(None), Subscription.status != SubscriptionStatus.on_hold)]
    clauses = []
    if query.expire_after is not None:
        clauses.append(and_(Subscription.expire.is_not(None), Subscription.expire >= query.expire_after))
    if query.expire_before is not None:
        clauses.append(and_(Subscription.expire.is_not(None), Subscription.expire <= query.expire_before))
    return clauses


def _subscription_activity_filters(query: SubscriptionListQuery) -> list:
    clauses = []
    if query.online_after is not None:
        clauses.append(and_(Subscription.online_at.is_not(None), Subscription.online_at >= query.online_after))
    if query.online_before is not None:
        clauses.append(and_(Subscription.online_at.is_not(None), Subscription.online_at <= query.online_before))
    if query.online:
        clauses.append(and_(Subscription.online_at.is_not(None), Subscription.online_at >= datetime.now(UTC) - _ONLINE_USERS_WINDOW))
    return clauses


def _subscription_host_filters(db: AsyncSession, query: SubscriptionListQuery) -> list:
    clauses = []
    if query.group_ids:
        clauses.append(Subscription.groups.any(Group.id.in_(query.group_ids)))
    if query.no_group:
        clauses.append(~Subscription.groups.any())
    if query.proxy_id:
        clauses.append(build_json_proxy_settings_search_condition(db, Subscription.proxy_settings, query.proxy_id))
    return clauses


def _subscription_page_window(stmt: Select, query: SubscriptionListQuery | SubscriptionSimpleListQuery) -> Select:
    if query.offset:
        stmt = stmt.offset(query.offset)
    if query.limit:
        stmt = stmt.limit(query.limit)
    return stmt


async def get_subscriptions_simple(
    db: AsyncSession,
    query: SubscriptionSimpleListQuery,
    admin: Admin | None = None,
) -> tuple[list[tuple[UUID]], int]:
    """Read a lightweight UUID page, with the full count before pagination."""
    clauses = _subscription_simple_filters(query, admin)
    stmt = select(Subscription.uuid)
    if clauses:
        stmt = stmt.where(and_(*clauses))
    if query.sort:
        stmt = stmt.order_by(*_subscription_simple_order(query))
    total = (await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar()
    stmt = stmt.limit(10000) if query.all else _subscription_page_window(stmt, query)
    result = await db.execute(stmt)
    return result.all(), total


def _subscription_simple_filters(query: SubscriptionSimpleListQuery, admin: Admin | None) -> list:
    clauses = []
    if query.uuids:
        clauses.append(_explicit_uuids(Subscription.uuid, query.uuids))
    if query.search:
        clauses.append(Subscription.uuid.cast(String).ilike(f"%{query.search}%"))
    if admin:
        clauses.append(Subscription.admin_id == admin.id)
    return clauses


def _subscription_simple_order(query: SubscriptionSimpleListQuery) -> list:
    clauses = []
    for option in query.sort:
        clause = _build_subscription_simple_sort_clause(option)
        clauses.extend(clause if isinstance(clause, tuple) else (clause,))
    return clauses


async def get_expired_subscriptions(
    db: AsyncSession,
    query: ExpiredSubscriptionsQuery,
    admin_id: int | None = None,
):
    conditions = _cleanup_target_subscription_conditions(query.expired_after, query.expired_before, admin_id, query.target)
    stmt = select(Subscription).where(*conditions)

    return (await db.execute(stmt)).unique().scalars().all()


def _cleanup_target_subscription_conditions(
    expired_after: datetime | None = None,
    expired_before: datetime | None = None,
    admin_id: int | None = None,
    target: Literal["expired", "limited", "on_hold", "disabled", "inactive"] = "expired",
):
    conditions, date_column = _cleanup_status_filters(target)
    if target not in ("expired", "inactive"):
        expired_after = expired_after.replace(tzinfo=None) if expired_after else None
        expired_before = expired_before.replace(tzinfo=None) if expired_before else None
    if expired_after:
        conditions.append(date_column >= expired_after)
    if expired_before:
        conditions.append(date_column <= expired_before)
    if admin_id is not None:
        conditions.append(Subscription.admin_id == admin_id)
    return conditions


def _cleanup_status_filters(target: str):
    if target == "expired":
        return [Subscription.is_expired], Subscription.expire
    if target == "inactive":
        # A never-connected user's inactivity begins at creation.
        return [], func.coalesce(Subscription.online_at, Subscription.created_at)
    statuses = {"limited": SubscriptionStatus.limited, "on_hold": SubscriptionStatus.on_hold,
                "disabled": SubscriptionStatus.disabled}
    return [Subscription.status == statuses[target]], Subscription.last_status_change


async def remove_expired_subscriptions(
    db: AsyncSession,
    expired_after: datetime | None = None,
    expired_before: datetime | None = None,
    admin_id: int | None = None,
    target: Literal["expired", "limited", "on_hold", "disabled", "inactive"] = "expired",
    dry_run: bool = False,
) -> tuple[list[str], list[Row]]:
    """
    Delete subscriptions matching a cleanup target.

    Returns UUIDs and deleted subscriptions still served by nodes, with their
    UUID, status and proxy settings for reliable access revocation.
    """
    conditions = _cleanup_target_subscription_conditions(expired_after, expired_before, admin_id, target)

    rows = (
        await db.execute(
            select(Subscription.uuid, Subscription.status, Subscription.proxy_settings).where(*conditions)
        )
    ).all()
    if not rows:
        return [], []

    uuids = [row.uuid for row in rows]

    if dry_run:
        return uuids, []

    subscription_uuids = [row.uuid for row in rows]

    for start in range(0, len(subscription_uuids), 1000):
        chunk = subscription_uuids[start : start + 1000]
        await release_allocations_by_subscription_uuids(db, chunk)
        await _delete_subscription_dependencies(db, chunk)
        await db.execute(delete(Subscription).where(Subscription.uuid.in_(chunk)))
    await db.commit()

    return uuids, [row for row in rows if row.status in (SubscriptionStatus.active, SubscriptionStatus.on_hold)]


async def get_active_to_expire_subscriptions(db: AsyncSession) -> list[Subscription]:
    stmt = (
        _review_subscription_select_stmt()
        .where(Subscription.status == SubscriptionStatus.active)
        .where(Subscription.is_expired)
    )

    return list((await db.execute(stmt)).unique().scalars().all())


async def get_active_to_limited_subscriptions(db: AsyncSession) -> list[Subscription]:
    stmt = (
        _review_subscription_select_stmt()
        .where(Subscription.status == SubscriptionStatus.active)
        .where(Subscription.is_limited)
    )

    return list((await db.execute(stmt)).unique().scalars().all())


async def get_on_hold_to_active_subscriptions(db: AsyncSession) -> list[Subscription]:
    stmt = (
        _review_subscription_select_stmt()
        .where(Subscription.status == SubscriptionStatus.on_hold)
        .where(Subscription.become_online)
        # Core-managed status is revision-fenced. The provider cannot activate
        # a paid subscription on a local on-hold timer or device connection.
        .where(false())
    )

    return list((await db.execute(stmt)).unique().scalars().all())


async def reload_review_subscriptions(db: AsyncSession, subscription_uuids: list[UUID]) -> None:
    """Load users picked by a review query again in place, e.g. after a rollback expired them."""
    if not subscription_uuids:
        return
    stmt = _review_subscription_select_stmt().where(_explicit_uuids(Subscription.uuid, subscription_uuids))
    (await db.execute(stmt.execution_options(populate_existing=True))).unique().scalars().all()


async def get_subscriptions_to_reset_data_usage(db: AsyncSession) -> list[Subscription]:
    """Read usage-reset candidates from the existing scheduled reset policy."""
    last_reset = _last_subscription_reset()
    reset_time = coalesce(last_reset.c.last_reset_at, Subscription.created_at)
    stmt = (
        _review_subscription_select_stmt()
        .outerjoin(last_reset, Subscription.uuid == last_reset.c.subscription_uuid)
        .where(
            Subscription.status.in_([SubscriptionStatus.active, SubscriptionStatus.limited]),
            Subscription.data_limit_reset_strategy != DataLimitResetStrategy.no_reset,
            false(),
            DateDiff(func.now(), reset_time) >= _reset_strategy_days(),
        )
    )
    return list((await db.execute(stmt)).unique().scalars().all())


def _last_subscription_reset():
    return (
        select(
            SubscriptionUsageResetLogs.subscription_uuid,
            func.max(SubscriptionUsageResetLogs.reset_at).label("last_reset_at"),
        )
        .group_by(SubscriptionUsageResetLogs.subscription_uuid)
        .subquery()
    )


def _reset_strategy_days():
    mapping = {
        DataLimitResetStrategy.day: 1, DataLimitResetStrategy.week: 7,
        DataLimitResetStrategy.month: 30, DataLimitResetStrategy.year: 365,
    }
    return case(*((Subscription.data_limit_reset_strategy == strategy, days) for strategy, days in mapping.items()), else_=None)


async def get_usage_percentage_reached_subscriptions(db: AsyncSession, percentage: int) -> list[Subscription]:
    """
    Get active users who have reached or exceeded the specified usage percentage threshold
    and don't have an existing notification reminder for this threshold.
    """
    # Subquery to check for existing notification reminders
    existing_reminder_subq = (
        select(NotificationReminder.subscription_uuid)
        .where(
            NotificationReminder.subscription_uuid == Subscription.uuid,
            NotificationReminder.type == ReminderType.data_usage,
            NotificationReminder.threshold == percentage,
        )
        .exists()
    )

    stmt = (
        _review_subscription_select_stmt()
        .options(joinedload(Subscription.notification_reminders))
        .where(Subscription.status == SubscriptionStatus.active)
        .where(Subscription.usage_percentage >= percentage)
        .where(not_(existing_reminder_subq))  # Only users without existing reminders
    )

    return list((await db.execute(stmt)).unique().scalars().all())


async def get_days_left_reached_subscriptions(db: AsyncSession, days: int) -> list[Subscription]:
    """
    Get active users who have reached or exceeded the specified days left threshold
    and don't have an existing notification reminder for this threshold.
    """
    # Subquery to check for existing notification reminders
    existing_reminder_subq = (
        select(NotificationReminder.subscription_uuid)
        .where(
            NotificationReminder.subscription_uuid == Subscription.uuid,
            NotificationReminder.type == ReminderType.expiration_date,
            NotificationReminder.threshold == days,
        )
        .exists()
    )

    stmt = (
        _review_subscription_select_stmt()
        .options(joinedload(Subscription.notification_reminders))
        .where(Subscription.status == SubscriptionStatus.active)
        .where(Subscription.expire.isnot(None))
        .where(Subscription.days_left == days)
        .where(not_(existing_reminder_subq))  # Only users without existing reminders
    )

    return list((await db.execute(stmt)).unique().scalars().all())


async def get_subscription_usages(
    db: AsyncSession,
    subscription_uuid: UUID,
    start: datetime,
    end: datetime,
    period: Period,
    node_id: int | None = None,
    group_by_node: bool = False,
) -> SubscriptionUsageStatsList:
    """Aggregate a single subscription's readings in complete local-time buckets."""
    trunc = _build_trunc_expression(db, period, NodeSubscriptionUsage.created_at, start)
    filters = _subscription_usage_filters(period, start, end, None, None, None)
    filters.append(NodeSubscriptionUsage.subscription_uuid == subscription_uuid)
    if node_id is not None:
        filters.append(NodeSubscriptionUsage.node_id == node_id)
    stmt = _subscription_usage_query(trunc, NodeSubscriptionUsage.__table__, filters, group_by_node, False)
    result = await db.execute(stmt)
    stats = _map_subscription_usage_stats(result.mappings(), start, db.bind.dialect.name, node_id)
    return SubscriptionUsageStatsList(period=period, start=start, end=end, stats=stats)


async def get_subscriptions_count_by_admin(db: AsyncSession, admin_id: int | None) -> int:
    """
    Gets the total count of users belonging to a specific admin.

    Args:
        db (AsyncSession): Database session.
        admin_id (int | None): Admin ID to filter by. If None, counts all users.

    Returns:
        int: Total count of users for the given admin.
    """
    stmt = select(func.count(Subscription.uuid))
    if admin_id is not None:
        stmt = stmt.where(Subscription.admin_id == admin_id)
    return (await db.execute(stmt)).scalar_one() or 0


async def lock_admin_quota_row(db: AsyncSession, admin_id: int) -> None:
    """Lock an admin row before quota-sensitive user creation.

    Call it before the transaction writes anything: the user count that follows must see the users
    committed by the previous holder of the lock.
    """
    dialect = db.bind.dialect.name
    if dialect == "sqlite":
        await db.execute(update(Admin).where(Admin.id == admin_id).values(id=Admin.id))
        return

    if dialect in ("mysql", "mariadb") and db.in_transaction():
        # REPEATABLE READ keeps the snapshot of the transaction's first read (authentication,
        # validation), so a count after the lock would miss users committed while waiting for it.
        # Nothing is written yet, so end that read-only transaction and let the count take a new one.
        await db.commit()
    await db.execute(select(Admin.id).where(Admin.id == admin_id).with_for_update())


async def begin_subscription_status_write(db: AsyncSession) -> None:
    """Share the exact SQLite write transaction between authorization and mutation."""
    if db.get_bind().dialect.name != "sqlite":
        return
    key = "locked_subscription_status_transaction"
    transaction = db.sync_session.get_transaction()
    if transaction is not None and db.info.get(key) is transaction:
        return
    await begin_immediate_if_sqlite(db)
    db.info[key] = db.sync_session.get_transaction()


async def get_subscriptions_for_status_update(
    db: AsyncSession, uuids: Sequence[UUID], *, admin_id: int | None,
) -> list[Subscription]:
    """Lock scoped subscriptions before reading the authority and transition facts."""
    if not uuids:
        return []
    await begin_subscription_status_write(db)
    stmt = select(Subscription).where(_explicit_uuids(Subscription.uuid, uuids))
    if admin_id is not None:
        stmt = stmt.where(Subscription.admin_id == admin_id)
    stmt = (
        stmt.order_by(Subscription.uuid)
        .with_for_update(of=Subscription)
        .execution_options(populate_existing=True)
    )
    return list((await db.scalars(stmt)).all())


async def get_subscriptions_by_uuids(db: AsyncSession, uuids: Sequence[UUID], *, load_admin_role: bool = False) -> list[Subscription]:
    """Retrieve subscriptions in the requested UUID order."""
    if not uuids:
        return []
    rows = await db.execute(
        _build_subscription_select_stmt(load_admin_role=load_admin_role).where(Subscription.uuid.in_(uuids))
    )
    by_uuid = {subscription.uuid: subscription for subscription in rows.unique().scalars().all()}
    return [by_uuid[uid] for uid in uuids if uid in by_uuid]


async def get_subscriptions_by_uuid_batch(
    db: AsyncSession,
    subscription_uuids: Sequence[UUID],
    *,
    load_admin_role: bool = False,
    load_group_inbounds: bool = False,
    load_usage_logs: bool = True,
    load_lifetime_used_traffic: bool = False,
    populate_existing: bool = False,
) -> list[Subscription]:
    """Load users in request order with optional history, aggregates and refreshed state."""
    if not subscription_uuids:
        return []

    stmt = _build_subscription_select_stmt(
        load_admin_role=load_admin_role,
        load_group_inbounds=load_group_inbounds,
        load_usage_logs=load_usage_logs,
        load_lifetime_used_traffic=load_lifetime_used_traffic,
    ).execution_options(populate_existing=populate_existing)
    result = await db.execute(stmt.where(_explicit_uuids(Subscription.uuid, subscription_uuids)))
    users_by_id = {user.uuid: user for user in result.unique().scalars().all()}
    return [users_by_id[subscription_uuid] for subscription_uuid in subscription_uuids if subscription_uuid in users_by_id]


async def get_subscriptions_count(db: AsyncSession, status: SubscriptionStatus = None, admin_id: int | None = None) -> int:
    """
    Gets the total count of users with optional filters.

    Args:
        db (AsyncSession): Database session.
        status (SubscriptionStatus, optional): Filter by user status.
        admin_id (int, optional): Filter by admin.
    Returns:
        int: Total count of users.
    """
    stmt = select(func.count(Subscription.uuid))

    filters = []
    if status:
        filters.append(Subscription.status == status)
    if admin_id:
        filters.append(Subscription.admin_id == admin_id)

    if filters:
        stmt = stmt.where(and_(*filters))

    result = await db.execute(stmt)
    return result.scalar()


def _build_subscription_count_metrics_query(
    statuses: list[SubscriptionStatus], online_since: datetime, admin_id: int | None = None
) -> Select:
    """Build one index-aware query for dashboard user counts."""
    online = and_(Subscription.online_at.isnot(None), Subscription.online_at >= online_since)
    if admin_id is not None:
        return _scoped_subscription_count_metrics(statuses, online, admin_id)
    status_columns = [
        func.count(case((Subscription.status == status, Subscription.uuid))).label(status.value) for status in statuses
    ]
    return select(*status_columns, func.count(case((online, Subscription.uuid))).label("online"))


def _scoped_subscription_count_metrics(statuses: list[SubscriptionStatus], online, admin_id: int) -> Select:
    owned = select(func.count(Subscription.uuid)).where(Subscription.admin_id == admin_id)
    status_columns = [owned.where(Subscription.status == status).scalar_subquery().label(status.value) for status in statuses]
    return select(*status_columns, owned.where(online).scalar_subquery().label("online"))


async def get_subscriptions_count_metrics(
    db: AsyncSession,
    statuses: list[SubscriptionStatus],
    online_window: timedelta,
    admin_id: int | None = None,
) -> tuple[dict[str, int], int]:
    """Return per-status, total, and recent-online user counts in one SELECT.

    The ``total`` value includes only the requested statuses. Pass every
    ``SubscriptionStatus`` value when a complete user count is required.
    """
    stmt = _build_subscription_count_metrics_query(statuses, datetime.now(UTC) - online_window, admin_id)
    row = (await db.execute(stmt)).one()

    status_counts = {status.value: int(getattr(row, status.value) or 0) for status in statuses}
    status_counts["total"] = sum(status_counts.values())
    return status_counts, int(row.online or 0)


def _subscription_uuid_for_username(username: str) -> UUID:
    # Core's managed technical identity already contains the canonical subscription UUID.
    # Other WayLane subscriptions receive an independent random UUID.
    if username.startswith("sub_"):
        try:
            return UUID(username[4:])
        except ValueError:
            pass
    return uuid4()


async def create_subscription(
    db: AsyncSession, new_user: SubscriptionCreate, groups: list[Group], admin: Admin, *, commit: bool = True
) -> Subscription:
    """Create the subscription, allocate peers, and optionally commit the transaction."""
    user = _new_subscription_row(new_user, groups, admin)
    db.add(user)
    await db.flush()
    await sync_user_allocations(db, user, accessible_tags=await tags_from_groups(groups))
    if new_user.next_plan:
        user.next_plan = NextPlan(subscription_uuid=user.uuid, **new_user.next_plan.model_dump())
        db.add(user.next_plan)
    if commit:
        await db.commit()
        await refresh_and_load_subscription(db, user)
    return user


def _new_subscription_row(draft: SubscriptionCreate, groups: list[Group], admin: Admin) -> Subscription:
    user = Subscription(
        uuid=draft.uuid,
        **draft.model_dump(exclude={"uuid", "group_ids", "expire", "proxy_settings", "next_plan", "on_hold_timeout"}),
    )
    user.admin = admin
    user.groups = groups
    user.expire = draft.expire or None
    user.on_hold_timeout = draft.on_hold_timeout or None
    if draft.hwid_limit is not None:
        user.hwid_limit = draft.hwid_limit
    user.proxy_settings = draft.proxy_settings.dict()
    return user


async def _delete_subscription_dependencies(db: AsyncSession, subscription_uuids: list[UUID]):
    """Remove all dependent rows referencing the given subscription UUIDs."""
    if not subscription_uuids:
        return

    await db.execute(
        subscriptions_groups_association.delete().where(
            _explicit_uuids(subscriptions_groups_association.c.subscription_uuid, subscription_uuids)
        )
    )


async def remove_subscription(db: AsyncSession, db_user: Subscription) -> Subscription:
    """
    Removes a user from the database.

    Args:
        db (AsyncSession): Database session.
        db_user (Subscription): Subscription to remove.

    Returns:
        Subscription: Removed user object.
    """
    await release_users_allocations(db, [db_user])
    await _delete_subscription_dependencies(db, [db_user.uuid])
    removed = await db.execute(delete(Subscription).where(Subscription.uuid == db_user.uuid))
    if removed.rowcount > 0:
        await commit_with_reconcile_intent(db)
    else:
        await db.commit()
    return db_user


async def remove_subscriptions(db: AsyncSession, db_users: list[Subscription]):
    """
    Removes multiple users from the database.

    Args:
        db (AsyncSession): Database session.
        db_users (list[Subscription]): List of user objects to be removed.
    """
    if not db_users:
        return

    subscription_uuids = list({user.uuid for user in db_users})

    await release_users_allocations(db, db_users)
    await _delete_subscription_dependencies(db, subscription_uuids)
    removed = await db.execute(delete(Subscription).where(_explicit_uuids(Subscription.uuid, subscription_uuids)))
    if removed.rowcount > 0:
        await commit_with_reconcile_intent(db)
    else:
        await db.commit()


async def modify_subscription(
    db: AsyncSession,
    db_user: Subscription,
    modify: SubscriptionModify,
    *,
    groups: list[Group] | None = None,
    commit: bool = True,
) -> Subscription:
    """Persist a validated patch, leaving response, delivery and notification to callers."""
    await _write_subscription_network_fields(db, db_user, modify, groups)
    changed_expiry, changed_usage = _write_subscription_lifecycle_fields(db_user, modify)
    _write_subscription_metadata(db_user, modify)
    await _write_next_plan(db, db_user, modify)
    db_user.edit_at = datetime.now(UTC)
    await _clear_changed_subscription_reminders(db, db_user, expiry=changed_expiry, usage=changed_usage)
    if commit:
        await db.commit()
        await refresh_and_load_subscription(db, db_user)
    return db_user


async def _write_subscription_network_fields(
    db: AsyncSession, user: Subscription, draft: SubscriptionModify, groups: list[Group] | None,
) -> None:
    if draft.proxy_settings is not None:
        user.proxy_settings = draft.proxy_settings.dict()
    if draft.group_ids is not None:
        user.groups = groups or await get_groups_by_ids(db, draft.group_ids, load_users=False, load_inbounds=True)
        await sync_user_allocations(db, user, accessible_tags=await tags_from_groups(user.groups))


def _write_subscription_lifecycle_fields(user: Subscription, draft: SubscriptionModify) -> tuple[bool, bool]:
    if draft.status is not None:
        user.status = (
            _resolve_enabled_subscription_status(user)
            if draft.status == SubscriptionStatus.active and user.status == SubscriptionStatus.disabled else draft.status
        )
    expiry = expiry_edit(
        user.status, draft.expire, entering_hold=draft.status is SubscriptionStatus.on_hold,
        clock=lambda: datetime.now(UTC),
    )
    if expiry is not None:
        user.expire = expiry.expiry
        if expiry.status != user.status:
            user.status = SubscriptionStatus(expiry.status)
    quota = quota_edit(user.status, draft.data_limit, lambda: user.used_traffic) if draft.data_limit is not None else None
    if quota is not None:
        user.data_limit = quota.limit
        if quota.status != user.status:
            user.status = SubscriptionStatus(quota.status)
    return bool(expiry and expiry.reset_reminder), bool(quota and quota.reset_reminder)


def _write_subscription_metadata(user: Subscription, draft: SubscriptionModify) -> None:
    if draft.note is not None:
        user.note = draft.note or None
    if draft.data_limit_reset_strategy is not None:
        user.data_limit_reset_strategy = draft.data_limit_reset_strategy
    if draft.on_hold_timeout is not None:
        user.on_hold_timeout = None if draft.on_hold_timeout == 0 else draft.on_hold_timeout
    if draft.on_hold_expire_duration is not None:
        user.on_hold_expire_duration = draft.on_hold_expire_duration
    if draft.hwid_limit is not None:
        user.hwid_limit = draft.hwid_limit


async def _write_next_plan(db: AsyncSession, user: Subscription, draft: SubscriptionModify) -> None:
    if "next_plan" not in draft.model_fields_set:
        return
    if draft.next_plan is not None:
        next_plan = draft.next_plan
        user.next_plan = NextPlan(
            subscription_uuid=user.uuid, subscription_template_id=next_plan.subscription_template_id,
            data_limit=next_plan.data_limit, expire=next_plan.expire, add_remaining_traffic=next_plan.add_remaining_traffic,
        )
    elif user.next_plan is not None:
        await db.delete(user.next_plan)


async def _clear_changed_subscription_reminders(
    db: AsyncSession, user: Subscription, *, expiry: bool, usage: bool,
) -> None:
    if not (expiry or usage):
        return
    key, usage_percentage, days_left = user.uuid, user.usage_percentage, user.days_left
    if usage:
        await delete_subscription_passed_notification_reminders(db, key, ReminderType.data_usage, usage_percentage)
    if expiry:
        await delete_subscription_passed_notification_reminders(db, key, ReminderType.expiration_date, days_left)


async def _reset_subscriptions_traffic_and_log(
    db: AsyncSession, subscription_uuids: Sequence[UUID], *, clean_chart_data: bool = False
) -> None:
    """Log and zero the users' traffic, drop their next plans and passed data-usage reminders, and reactivate
    limited users, with the same few statements for any number of users.

    The traffic is logged from the row as the reset writes it, not from the copy loaded before: record_usages keeps
    adding to `used_traffic` meanwhile, and logging a stale value then writing 0 drops that traffic from both the
    new period and the lifetime total. The rows are locked first (PostgreSQL/MySQL); on SQLite the INSERT is the
    first write, so it takes the write lock before it reads them."""
    if not subscription_uuids:
        return
    selected = _explicit_uuids(Subscription.uuid, subscription_uuids)
    await db.execute(select(Subscription.uuid).where(selected).order_by(Subscription.uuid).with_for_update())
    await db.execute(_capture_reset_traffic(selected))
    await db.execute(_zero_reset_traffic(selected))
    await _drop_reset_subscription_state(db, subscription_uuids, clean_chart_data=clean_chart_data)


def _capture_reset_traffic(selected):
    at = bindparam("reset_at", datetime.now(UTC), type_=SubscriptionUsageResetLogs.reset_at.type)
    return insert(SubscriptionUsageResetLogs.__table__).from_select(
        ["subscription_uuid", "used_traffic_at_reset", "reset_at"],
        select(Subscription.uuid, Subscription.used_traffic, at).where(selected),
    )


def _zero_reset_traffic(selected):
    status = case((Subscription.status == SubscriptionStatus.limited, SubscriptionStatus.active), else_=Subscription.status)
    return (
        update(Subscription).where(selected).values(used_traffic=0, status=status)
        .execution_options(synchronize_session=False)
    )


async def _drop_reset_subscription_state(
    db: AsyncSession, subscription_uuids: Sequence[UUID], *, clean_chart_data: bool,
) -> None:
    await db.execute(delete(NextPlan).where(_explicit_uuids(NextPlan.subscription_uuid, subscription_uuids)))
    await db.execute(
        delete(NotificationReminder).where(
            _explicit_uuids(NotificationReminder.subscription_uuid, subscription_uuids),
            NotificationReminder.type == ReminderType.data_usage,
            NotificationReminder.threshold > 0,
        )
    )
    if clean_chart_data:
        await db.execute(delete(NodeSubscriptionUsage).where(_explicit_uuids(NodeSubscriptionUsage.subscription_uuid, subscription_uuids)))


async def clear_subscription_node_usages(db: AsyncSession, subscription_uuid: UUID, *, before: datetime | None = None) -> None:
    stmt = delete(NodeSubscriptionUsage).where(NodeSubscriptionUsage.subscription_uuid == subscription_uuid)
    if before is not None:
        stmt = stmt.where(NodeSubscriptionUsage.created_at <= before)
    await db.execute(stmt)


type AdmissionProbe = Callable[[AsyncSession, Sequence[UUID], datetime], Awaitable[set[UUID]]]


async def _reset_traffic_and_record_admission(
    db: AsyncSession, subjects: Sequence[UUID], *, clean_chart_data: bool, admission: AdmissionProbe | None,
) -> None:
    if not subjects:
        return
    if admission is None:
        await _reset_subscriptions_traffic_and_log(db, subjects, clean_chart_data=clean_chart_data)
        return
    # The scoped caller holds the current rows through both observations and the reset.
    now = datetime.now(UTC)
    previously_admitted = await admission(db, subjects, now)
    await _reset_subscriptions_traffic_and_log(db, subjects, clean_chart_data=clean_chart_data)
    if (await admission(db, subjects, now)) - previously_admitted:
        await mark_reconcile_intent(db)


async def reset_subscription_data_usage(
    db: AsyncSession, db_user: Subscription, *, clean_chart_data: bool = False, commit: bool = True,
    admission: AdmissionProbe | None = None,
) -> Subscription:
    """
    Resets the data usage of a user and logs the reset.

    Args:
        db (AsyncSession): Database session.
        dbuser (Subscription): The user object whose data usage is to be reset.

    Returns:
        Subscription: The updated user object.
    """
    await _reset_traffic_and_record_admission(db, [db_user.uuid], clean_chart_data=clean_chart_data, admission=admission)

    if commit:
        await db.commit()
        await refresh_and_load_subscription(db, db_user)
    else:
        # The reset ran in SQL: reload what it changed so the caller keeps editing an up-to-date user
        await db.refresh(db_user, attribute_names=["used_traffic", "status", "next_plan"])
    return db_user


async def reset_subscription_data_usage_once(
    db: AsyncSession, db_user: Subscription, operation_uuid: UUID, *, clean_chart_data: bool = False,
    admission: AdmissionProbe | None = None,
) -> bool:
    """Apply usage reset and receipt atomically; return whether this call applied it.

    Caller must serialize the SQLite transaction before reading the subscription.
    On PostgreSQL/MySQL the subscription row is the serialization boundary.
    """
    subscription_uuid = db_user.uuid
    await db.execute(select(Subscription.uuid).where(Subscription.uuid == subscription_uuid).with_for_update())
    existing = (
        await db.execute(
            select(SubscriptionTrafficResetOperation.operation_uuid)
            .where(
                SubscriptionTrafficResetOperation.subscription_uuid == subscription_uuid,
                SubscriptionTrafficResetOperation.operation_uuid == operation_uuid,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if existing is None:
        await _reset_traffic_and_record_admission(
            db, [subscription_uuid], clean_chart_data=clean_chart_data, admission=admission,
        )
        db.add(SubscriptionTrafficResetOperation(subscription_uuid=subscription_uuid, operation_uuid=operation_uuid))
    await db.commit()
    await refresh_and_load_subscription(db, db_user)
    return existing is None


async def bulk_reset_subscription_data_usage(
    db: AsyncSession, users: list[Subscription], *, clean_chart_data: bool = False, commit: bool = True,
    admission: AdmissionProbe | None = None,
) -> list[Subscription]:
    """
    Resets the data usage for a list of users and logs the reset.

    The users are reloaded with `populate_existing`: with `commit=False`, pending in-memory changes on them are
    discarded, so flush them first.

    Args:
        db (AsyncSession): Database session.
        users (list[Subscription]): The list of user objects whose data usage is to be reset.

    Returns:
        list[Subscription]: The updated list of user objects.
    """
    subscription_uuids = [db_user.uuid for db_user in users]
    await _reset_traffic_and_record_admission(
        db, subscription_uuids, clean_chart_data=clean_chart_data, admission=admission,
    )
    if commit:
        await db.commit()
    # One reload for all users (with the node-sync relations), without materializing their reset history
    return await get_subscriptions_by_uuid_batch(
        db,
        subscription_uuids,
        load_admin_role=True,
        load_group_inbounds=True,
        load_usage_logs=False,
        load_lifetime_used_traffic=True,
        populate_existing=True,
    )


def build_revoked_proxy_settings(db_user: Subscription) -> dict:
    proxy_settings = ProxyTable()
    proxy_settings.shadowsocks.method = db_user.proxy_settings.get("shadowsocks", {}).get(
        "method", "chacha20-ietf-poly1305"
    )
    proxy_settings.wireguard.peer_ips = db_user.proxy_settings.get("wireguard", {}).get("peer_ips", []) or []
    return proxy_settings.dict()


async def reset_subscription_by_next(
    db: AsyncSession, db_user: Subscription, *, clean_chart_data: bool = False
) -> Subscription:
    """Apply the stored next plan, reset usage in the same transaction, and refresh."""
    now = datetime.now(UTC)
    db_user.status, db_user.on_hold_expire_duration, db_user.on_hold_timeout = SubscriptionStatus.active, None, None
    db_user.edit_at = now
    remaining = (db_user.data_limit or 0) - db_user.used_traffic
    plan = db_user.next_plan
    remainder = remaining if plan.add_remaining_traffic else 0
    if plan.subscription_template_id is None:
        db_user.data_limit = plan.data_limit + remainder
        db_user.expire = _future_plan_time(now, plan.expire)
    else:
        await _reset_using_subscription_template(db, db_user, plan, now, remainder)
    await _reset_subscriptions_traffic_and_log(db, [db_user.uuid], clean_chart_data=clean_chart_data)
    await db.commit()
    await refresh_and_load_subscription(db, db_user)
    return db_user


def _future_plan_time(now: datetime, seconds: int | None) -> datetime | None:
    return now + timedelta(seconds=seconds) if seconds else None


async def _reset_using_subscription_template(
    db: AsyncSession, user: Subscription, plan: NextPlan, now: datetime, remainder: int,
) -> None:
    template = await plan.awaitable_attrs.subscription_template
    user.groups = await template.awaitable_attrs.groups
    await sync_user_allocations(db, user, accessible_tags=await tags_from_groups(user.groups))
    user.data_limit = template.data_limit + remainder
    _apply_subscription_template_timing(user, template, now)
    if template.extra_settings:
        proxy = deepcopy(user.proxy_settings)
        proxy["shadowsocks"]["method"] = template.extra_settings["method"] or "chacha20-ietf-poly1305"
        user.proxy_settings = proxy
    user.data_limit_reset_strategy = template.data_limit_reset_strategy


def _apply_subscription_template_timing(user: Subscription, template, now: datetime) -> None:
    if template.status is not SubscriptionStatusCreate.on_hold:
        user.expire = _future_plan_time(now, template.expire_duration)
        return
    user.status = SubscriptionStatus.on_hold
    user.on_hold_expire_duration = template.expire_duration
    user.on_hold_timeout = _future_plan_time(now, template.on_hold_timeout)
    # Only connections after renewal may start the plan.
    user.online_at = None
    user.expire = None


async def revoke_subscription_sub(
    db: AsyncSession, db_user: Subscription, *, proxy_settings: dict | None = None
) -> Subscription:
    """
    Revokes the subscription of a user and updates proxies settings.

    Args:
        db (AsyncSession): Database session.
        db_user (Subscription): The user object whose subscription is to be revoked.

    Returns:
        Subscription: The updated user object.
    """
    db_user.sub_revoked_at = datetime.now(UTC)
    db_user.clear_legacy_link()
    db_user.access_generation += 1
    db_user.proxy_settings = proxy_settings if proxy_settings is not None else build_revoked_proxy_settings(db_user)
    await commit_with_reconcile_intent(db)
    # Keep the generation this command committed, not a later rotation's link.
    await load_subscription_attrs(db_user)
    return db_user


async def bulk_revoke_subscription_sub(
    db: AsyncSession, users: list[Subscription], *, proxy_settings_by_subscription_uuid: dict[UUID, dict] | None = None
) -> list[Subscription]:
    """
    Revoke subscriptions for multiple users in a single transaction.

    Args:
        db (AsyncSession): Database session.
        users (list[Subscription]): Users whose subscriptions should be revoked.

    Returns:
        list[Subscription]: The refreshed users.
    """
    revoked_at = datetime.now(UTC)
    for user in users:
        user.sub_revoked_at = revoked_at
        user.clear_legacy_link()
        user.access_generation += 1
        user.proxy_settings = (
            proxy_settings_by_subscription_uuid.get(user.uuid)
            if proxy_settings_by_subscription_uuid is not None and user.uuid in proxy_settings_by_subscription_uuid
            else build_revoked_proxy_settings(user)
        )

    if users:
        await commit_with_reconcile_intent(db)
    else:
        await db.commit()
    for user in users:
        await load_subscription_attrs(user, load_admin_role=True)
    return users


@asynccontextmanager
async def _subscription_update_read_session(db: AsyncSession) -> AsyncIterator[AsyncSession]:
    """Read committed updates without reusing the caller's pre-flush snapshot."""
    await flush_user_sub_updates()
    # MySQL/MariaDB REPEATABLE READ may already have a snapshot from the
    # authorization/user lookup. A separate session sees the flushed rows
    # without committing or rolling back any work owned by the caller.
    async with AsyncSession(bind=db.bind, expire_on_commit=False) as read_db:
        yield read_db


async def subscription_update(
    db: AsyncSession, subscription_uuid: UUID, user_agent: str, ip: str | None = None, hwid: str | None = None
) -> None:
    """
    Queue a subscription-update row. The request session is unused; writes are
    flushed in the background so the public /sub path stays read-mostly.

    Args:
        db (AsyncSession): Database session (unused; kept for call-site compatibility).
        subscription_uuid (UUID): Canonical subscription UUIDv4 whose update is queued.
        user_agent (str): The user agent string.
        ip (str | None): The client IP address.
        hwid (str | None): The hardware ID of the client.
    """
    _ = db
    await queue_user_sub_update(subscription_uuid, user_agent, ip=ip, hwid=hwid)


async def get_subscriptions_sub_update_list(
    db: AsyncSession, subscription_uuid: UUID, offset: int = 0, limit: int = 10
) -> tuple[Sequence[SubscriptionUpdate], int]:
    stmt = (
        select(SubscriptionUpdate)
        .where(SubscriptionUpdate.subscription_uuid == subscription_uuid)
        .order_by(desc(SubscriptionUpdate.created_at))
    )

    async with _subscription_update_read_session(db) as read_db:
        result = await read_db.execute(select(func.count()).select_from(stmt.subquery()))
        count = result.scalar() or 0

        if offset:
            stmt = stmt.offset(offset)
        if limit:
            stmt = stmt.limit(limit)

        result = (await read_db.execute(stmt)).unique().scalars().all()

    return result, count


def _subscription_update_from_clause(
    subscription_uuid: UUID | None = None,
    admin_id: int | None = None,
):
    conditions = []
    if subscription_uuid is not None:
        conditions.append(SubscriptionUpdate.subscription_uuid == subscription_uuid)
        from_clause = SubscriptionUpdate.__table__
    elif admin_id is not None:
        from_clause = SubscriptionUpdate.__table__.join(
            Subscription, SubscriptionUpdate.subscription_uuid == Subscription.uuid
        )
        conditions.append(Subscription.admin_id == admin_id)
    else:
        # The owner-wide chart does not read any users columns. Keeping this
        # history-only lets the created_at index drive the global time range.
        from_clause = SubscriptionUpdate.__table__
    return from_clause, conditions


async def get_subscriptions_agent_counts(
    db: AsyncSession,
    subscription_uuid: UUID | None = None,
    admin_id: int | None = None,
    start: datetime | None = None,
    end: datetime | None = None,
    period: Period | None = None,
) -> list[tuple[str, int]]:
    stmt = select(SubscriptionUpdate.user_agent, func.count().label("count"))
    from_clause, conditions = _subscription_update_from_clause(subscription_uuid=subscription_uuid, admin_id=admin_id)

    if start is not None:
        start_utc = (
            get_complete_period_start_for_filter(start, period) if period is not None else to_utc_for_filter(start)
        )
        conditions.append(SubscriptionUpdate.created_at >= start_utc)
    if end is not None:
        conditions.append(SubscriptionUpdate.created_at < to_utc_for_filter(end))

    stmt = stmt.select_from(from_clause)
    if conditions:
        stmt = stmt.where(and_(*conditions))
    stmt = stmt.group_by(SubscriptionUpdate.user_agent)

    async with _subscription_update_read_session(db) as read_db:
        result = await read_db.execute(stmt)
    return [(agent, count) for agent, count in result.all()]


async def get_subscriptions_agent_stats(
    db: AsyncSession,
    start: datetime,
    end: datetime,
    period: Period = Period.hour,
    subscription_uuid: UUID | None = None,
    admin_id: int | None = None,
) -> list[dict]:
    """Retrieve subscription update counts grouped by agent and period."""
    trunc = _build_trunc_expression(db, period, SubscriptionUpdate.created_at, start)
    where_from, filters = _subscription_update_from_clause(subscription_uuid=subscription_uuid, admin_id=admin_id)
    stmt = _agent_stats_query(trunc, where_from, filters, start, end, period)
    async with _subscription_update_read_session(db) as read_db:
        result = await read_db.execute(stmt)
    return _agent_stat_rows(result.mappings(), start, db.bind.dialect.name)


def _agent_stats_query(trunc, tables, filters, start: datetime, end: datetime, period: Period):
    lower = get_complete_period_start_for_filter(start, period)
    upper = to_utc_for_filter(end)
    return (
        select(trunc.label("period_start"), SubscriptionUpdate.user_agent.label("agent"), func.count().label("count"))
        .select_from(tables)
        .where(and_(*filters, SubscriptionUpdate.created_at >= lower, SubscriptionUpdate.created_at < upper))
        .group_by(trunc, SubscriptionUpdate.user_agent)
        .order_by(trunc)
    )


def _agent_stat_rows(rows, start: datetime, dialect: str) -> list[dict]:
    result = []
    for row in rows:
        values = dict(row)
        attach_timezone_to_period_start(values, start.tzinfo, dialect)
        result.append(values)
    return result


class _SqlExpiryDeletionStore:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.rows: dict[UUID, Subscription] = {}
        self.target_status = [SubscriptionStatus.expired]
        self.auto_delete = func.coalesce(
            Subscription.auto_delete_in_days, literal(user_cleanup_settings.autodelete_days)
        )

    def eligible(self):
        return self.auto_delete >= 0, Subscription.status.in_(self.target_status)

    async def candidates(self, include_limited_users: bool) -> list[ExpiryCandidate]:
        if include_limited_users:
            self.target_status.append(SubscriptionStatus.limited)
        query = select(Subscription.uuid, Subscription.last_status_change, self.auto_delete).where(*self.eligible())
        return [ExpiryCandidate(*row) for row in (await self.db.execute(query)).all()]

    async def snapshot(self, subscription_ids: list[UUID]) -> list[SubscriptionNotificationResponse]:
        await begin_subscription_status_write(self.db)
        # Allocator and configuration changes lock pools before subscriptions.
        await ensure_wireguard_subnet_pools(self.db)
        query = (
            select(Subscription, self.auto_delete)
            .where(*self.eligible(), _explicit_uuids(Subscription.uuid, subscription_ids))
            .order_by(Subscription.uuid)
            .with_for_update(of=Subscription)
            .execution_options(populate_existing=True)
        )
        snapshots = []
        for user, days in (await self.db.execute(query)).all():
            deadline = ExpiryCandidate(user.uuid, user.last_status_change, days).deadline()
            if deadline is None or deadline > datetime.now(UTC):
                continue
            await load_subscription_attrs(user)
            self.rows[user.uuid] = user
            snapshots.append(SubscriptionNotificationResponse.model_validate(user))
        return snapshots

    async def commit_deletion(self, subscription_ids: list[UUID]) -> None:
        current = [self.rows[key] for key in subscription_ids if key in self.rows]
        if current:
            await remove_subscriptions(self.db, current)
        else:
            await self.db.rollback()


async def autodelete_expired_subscriptions(
    db: AsyncSession, include_limited_users: bool = False
) -> list[SubscriptionNotificationResponse]:
    return await delete_due_subscriptions(
        _SqlExpiryDeletionStore(db), include_limited_users, clock=lambda: datetime.now(UTC)
    )


async def get_all_subscriptions_usages(
    db: AsyncSession,
    admins: Sequence[str] | None,
    start: datetime,
    end: datetime,
    period: Period = Period.hour,
    node_id: int | None = None,
    group_by_node: bool = False,
    core_id: int | None = None,
    group_by_admin: bool = False,
) -> SubscriptionUsageStatsList:
    """Aggregate authorized subscription traffic within complete timezone-aligned buckets."""
    trunc = _build_trunc_expression(db, period, NodeSubscriptionUsage.created_at, start)
    from_clause = _subscription_usage_tables(db.bind.dialect.name, admins, group_by_admin)
    filters = _subscription_usage_filters(period, start, end, admins, node_id, core_id)
    statement = _subscription_usage_query(trunc, from_clause, filters, group_by_node, group_by_admin)
    result = await db.execute(statement)
    stats = _map_subscription_usage_stats(result.mappings(), start, db.bind.dialect.name, node_id)
    return SubscriptionUsageStatsList(period=period, start=start, end=end, stats=stats)


def _subscription_usage_tables(dialect: str, admins: Sequence[str] | None, group_by_admin: bool):
    tables = NodeSubscriptionUsage.__table__
    if _usage_history_needs_subscriptions_join(dialect, admins, group_by_admin):
        tables = tables.join(Subscription, Subscription.uuid == NodeSubscriptionUsage.subscription_uuid)
    if admins:
        tables = tables.join(Admin, Admin.id == Subscription.admin_id)
    return tables


def _subscription_usage_filters(
    period: Period, start: datetime, end: datetime, admins: Sequence[str] | None,
    node_id: int | None, core_id: int | None,
):
    filters = [
        NodeSubscriptionUsage.created_at >= get_complete_period_start_for_filter(start, period),
        NodeSubscriptionUsage.created_at < to_utc_for_filter(end),
    ]
    if admins:
        filters.append(Admin.username.in_(admins))
    if core_id is not None:
        filters.append(NodeSubscriptionUsage.node_id.in_(select(Node.id).where(Node.core_config_id == core_id)))
    if node_id is not None:
        filters.append(NodeSubscriptionUsage.node_id == node_id)
    return filters


def _subscription_usage_group(by_node: bool, by_admin: bool):
    if by_node:
        return NodeSubscriptionUsage.node_id, "node_id"
    if by_admin:
        return Subscription.admin_id, "admin_id"
    return None, None


def _subscription_usage_query(trunc, from_clause, filters, by_node: bool, by_admin: bool):
    group, label = _subscription_usage_group(by_node, by_admin)
    traffic = func.sum(NodeSubscriptionUsage.used_traffic).label("total_traffic")
    dimensions = [trunc.label("period_start")]
    if group is not None:
        dimensions.append(func.coalesce(group, 0).label(label))
    stmt = select(*dimensions, traffic).select_from(from_clause).where(and_(*filters))
    return stmt.group_by(trunc, group).order_by(trunc) if group is not None else stmt.group_by(trunc).order_by(trunc)


def _map_subscription_usage_stats(rows, start: datetime, dialect: str, node_id: int | None):
    stats = {}
    fallback = node_id if node_id is not None else -1
    for row in rows:
        values = dict(row)
        node_key = values.pop("node_id", fallback)
        stats_key = values.pop("admin_id", node_key)
        attach_timezone_to_period_start(values, start.tzinfo, dialect)
        stats.setdefault(stats_key, []).append(SubscriptionUsageStat(**values))
    return stats


def _usage_history_needs_subscriptions_join(dialect: str, admins_filter: Sequence[str] | None, group_by_admin: bool) -> bool:
    # PostgreSQL, MySQL and MariaDB delete a user's history rows through ON DELETE CASCADE, so joining every row to
    # users only matters for admin scoping. SQLite does not enforce foreign keys and keeps orphan rows to filter out.
    return bool(admins_filter) or group_by_admin or dialect == "sqlite"


async def get_subscription_count_metric_stats(
    db: AsyncSession,
    admins: Sequence[str] | None,
    start: datetime,
    end: datetime,
    period: Period = Period.hour,
    metric: SubscriptionCountMetric = SubscriptionCountMetric.online,
    node_id: int | None = None,
    group_by_node: bool = False,
) -> SubscriptionCountMetricStatsList:
    """Retrieve one distinct subscription count metric from usage rows."""
    validate_user_count_metric_scope(metric, node_id=node_id, group_by_node=group_by_node)
    parts = _build_subscription_count_query_parts(db, admins, start, end, period, metric, node_id)
    count = _build_subscription_count_metric_expression(metric).label("count")
    whole_range = select(count).select_from(parts["from_clause"]).where(and_(*parts["conditions"]))
    buckets = _subscription_count_buckets(parts, metric, count, group_by_node)
    total = await db.execute(whole_range)
    rows = (await db.execute(buckets)).mappings()
    return SubscriptionCountMetricStatsList(
        metric=metric, period=period, start=start, end=end,
        count_during_period=total.scalar_one() or 0, stats=_map_subscription_count_stats(rows, start, parts),
    )


def _subscription_count_buckets(parts: dict, metric: SubscriptionCountMetric, count, group_by_node: bool):
    if _subscription_count_buckets_from_distinct_pairs(parts["dialect"]):
        return _build_subscription_count_buckets_from_distinct_pairs(parts, metric, group_by_node)
    trunc = parts["trunc_expr"]
    groups = [trunc]
    columns = [trunc.label("period_start")]
    if group_by_node:
        groups.append(NodeSubscriptionUsage.node_id)
        columns.append(func.coalesce(NodeSubscriptionUsage.node_id, 0).label("node_id"))
    return (
        select(*columns, count).select_from(parts["from_clause"]).where(and_(*parts["conditions"]))
        .group_by(*groups).order_by(*groups)
    )


def _map_subscription_count_stats(rows, start: datetime, parts: dict) -> dict:
    stats = {}
    for row in rows:
        values = dict(row)
        key = values.pop("node_id", parts["stats_key"])
        attach_timezone_to_period_start(values, start.tzinfo, parts["dialect"])
        stats.setdefault(key, []).append(SubscriptionCountMetricStat(**values))
    return stats


def _build_subscription_count_query_parts(
    db: AsyncSession,
    admins: Sequence[str] | None,
    start: datetime,
    end: datetime,
    period: Period,
    metric: SubscriptionCountMetric,
    node_id: int | None,
) -> dict:
    return {
        "conditions": _subscription_usage_filters(period, start, end, admins, node_id, None),
        "dialect": db.bind.dialect.name,
        "from_clause": _subscription_count_tables(metric, admins),
        "stats_key": node_id if node_id is not None else -1,
        "trunc_expr": _build_trunc_expression(db, period, NodeSubscriptionUsage.created_at, start),
    }


def _subscription_count_tables(metric: SubscriptionCountMetric, admins: Sequence[str] | None):
    # Online counts only need usage history unless the owner must also be determined.
    # Status metrics require the current Subscription row even without an admin scope.
    tables = NodeSubscriptionUsage.__table__
    if metric != SubscriptionCountMetric.online or admins:
        tables = tables.join(Subscription, Subscription.uuid == NodeSubscriptionUsage.subscription_uuid)
    if admins:
        tables = tables.join(Admin, Admin.id == Subscription.admin_id)
    return tables


def _build_subscription_count_metric_expression(metric: SubscriptionCountMetric):
    return func.count(func.distinct(_subscription_count_metric_subscription_uuid(metric)))


def _subscription_count_metric_subscription_uuid(metric: SubscriptionCountMetric):
    """The subscription UUID counted by this metric, NULL for non-matching rows."""
    if metric == SubscriptionCountMetric.online:
        return NodeSubscriptionUsage.subscription_uuid
    if metric == SubscriptionCountMetric.expired:
        return case(
            (Subscription.status == SubscriptionStatus.expired, NodeSubscriptionUsage.subscription_uuid), else_=None
        )
    if metric == SubscriptionCountMetric.limited:
        return case(
            (Subscription.status == SubscriptionStatus.limited, NodeSubscriptionUsage.subscription_uuid), else_=None
        )
    raise ValueError(f"Unsupported user count metric: {metric}")


def _subscription_count_buckets_from_distinct_pairs(dialect: str) -> bool:
    # PostgreSQL cannot hash count(DISTINCT ...), so a per-bucket count sorts every history row in range.
    # MySQL and MariaDB are faster with plain count(DISTINCT ...).
    return dialect == "postgresql"


def _build_subscription_count_buckets_from_distinct_pairs(
    query_parts: dict, metric: SubscriptionCountMetric, group_by_node: bool
):
    """Per-bucket distinct user counts as a count over DISTINCT (bucket, [node,] user) rows.

    Same result as count(DISTINCT ...) per bucket: a NULL subscription UUID (a row the metric does not count) is kept as
    one pair, so its bucket still appears, and count() skips it.
    """
    pairs = _distinct_subscription_metric_pairs(query_parts, metric, group_by_node)
    group_columns = [pairs.c.period_start]
    output_columns = [pairs.c.period_start]
    if group_by_node:
        group_columns.append(pairs.c.node_id)
        output_columns.append(func.coalesce(pairs.c.node_id, 0).label("node_id"))
    return (
        select(*output_columns, func.count(pairs.c.subscription_uuid).label("count"))
        .group_by(*group_columns)
        .order_by(*group_columns)
    )


def _distinct_subscription_metric_pairs(parts: dict, metric: SubscriptionCountMetric, group_by_node: bool):
    columns = [parts["trunc_expr"].label("period_start")]
    if group_by_node:
        columns.append(NodeSubscriptionUsage.node_id.label("node_id"))
    return (
        select(*columns, _subscription_count_metric_subscription_uuid(metric).label("subscription_uuid"))
        .select_from(parts["from_clause"])
        .where(and_(*parts["conditions"]))
        .distinct()
        .subquery()
    )


async def update_subscriptions_status(
    db: AsyncSession, users: list[Subscription], status: SubscriptionStatus
) -> list[Subscription]:
    """Recheck locked candidates, then atomically write status and delivery intent."""
    if not users:
        return []
    uuids = [user.uuid for user in users]
    await begin_subscription_status_write(db)
    locked = _locked_due_status_rows(uuids, status)
    current = list((await db.execute(locked)).unique().scalars())
    if not current:
        await db.rollback()
        return []
    changed_at = datetime.now(UTC)
    await db.execute(_write_review_status(current, status, changed_at))
    await commit_with_reconcile_intent(db)
    for user in current:
        set_committed_value(user, "status", status)
        set_committed_value(user, "last_status_change", changed_at)
    return current


def _locked_due_status_rows(uuids: list[UUID], status: SubscriptionStatus) -> Select:
    still_due = Subscription.is_expired if status == SubscriptionStatus.expired else Subscription.is_limited
    return (
        _review_subscription_select_stmt()
        .where(_explicit_uuids(Subscription.uuid, uuids), Subscription.status == SubscriptionStatus.active, still_due)
        .order_by(Subscription.uuid)
        .with_for_update(of=Subscription)
        .execution_options(populate_existing=True)
    )


def _write_review_status(users: list[Subscription], status: SubscriptionStatus, changed_at: datetime):
    return (
        update(Subscription)
        .where(_explicit_uuids(Subscription.uuid, [user.uuid for user in users]))
        .values(status=status, last_status_change=changed_at)
        .execution_options(synchronize_session=False)
    )


async def start_subscriptions_expire(db: AsyncSession, users: list[Subscription]) -> list[Subscription]:
    """Start held subscriptions and retain the already-loaded usage aggregate."""
    if not users:
        return []
    now = datetime.now(UTC)
    reseted_usage = _snapshot_reseted_usage(users)
    params = [_start_held_subscription(user, now) for user in users]
    await db.execute(_start_held_subscriptions_stmt(), params)
    await db.commit()
    _restore_reseted_usage(users, reseted_usage)
    return users


def _start_held_subscription(user: Subscription, now: datetime) -> dict:
    duration = _safe_on_hold_expire_duration(user.on_hold_expire_duration)
    expire = now + timedelta(seconds=duration) if duration is not None else None
    user.expire = expire
    user.on_hold_expire_duration = None
    user.on_hold_timeout = None
    user.status = SubscriptionStatus.active
    return {"u_id": user.uuid, "u_expire": expire}


def _start_held_subscriptions_stmt():
    return (
        update(Subscription.__table__)
        .where(Subscription.__table__.c.uuid == bindparam("u_id"))
        .values(
            expire=bindparam("u_expire"), on_hold_expire_duration=None, on_hold_timeout=None,
            status=SubscriptionStatus.active,
        )
        .execution_options(synchronize_session=False)
    )


async def create_notification_reminder(
    db: AsyncSession,
    reminder_type: ReminderType,
    expires_at: datetime,
    subscription_uuid: UUID,
    threshold: int | None = None,
) -> NotificationReminder:
    """
    Creates a new notification reminder.

    Args:
        db (AsyncSession): The database session.
        reminder_type (ReminderType): The type of reminder.
        expires_at (datetime): The expiration time of the reminder.
        subscription_uuid (UUID): Canonical subscription UUIDv4.
        threshold (Optional[int]): The threshold value to check for (e.g., days left or usage percent).

    Returns:
        NotificationReminder: The newly created NotificationReminder object.
    """
    reminder = NotificationReminder(type=reminder_type, expires_at=expires_at, subscription_uuid=subscription_uuid)
    if threshold is not None:
        reminder.threshold = threshold
    db.add(reminder)
    await db.commit()
    return reminder


async def bulk_create_notification_reminders(db: AsyncSession, reminder_data: list[dict]) -> None:
    """
    Bulk creates notification reminders.

    Args:
        db (AsyncSession): The database session.
        reminder_data (List[dict]): List of reminder dictionaries with keys: subscription_uuid, type, threshold, expires_at
    """
    if not reminder_data:
        return

    reminders = []
    for data in reminder_data:
        reminder = NotificationReminder(
            type=data["type"],
            expires_at=data["expires_at"],
            subscription_uuid=data["subscription_uuid"],
            threshold=data.get("threshold"),
        )
        reminders.append(reminder)

    db.add_all(reminders)
    await db.commit()


async def delete_subscription_passed_notification_reminders(
    db: AsyncSession, subscription_uuid: UUID, type: ReminderType, threshold: int
) -> None:
    """
    Deletes user reminders passed.

    Args:
        db (AsyncSession): The database session.
        subscription_uuid (UUID): Canonical subscription UUIDv4.
        reminder_type (ReminderType): The type of reminder to delete.
        threshold (int): The threshold to delete (e.g., days left or usage percent).
    """
    conditions = [NotificationReminder.subscription_uuid == subscription_uuid, NotificationReminder.type == type]

    if type == ReminderType.data_usage:
        conditions.append(NotificationReminder.threshold > threshold)
    if type == ReminderType.expiration_date:
        conditions.append(NotificationReminder.threshold < threshold)

    stmt = delete(NotificationReminder).where(and_(*conditions))
    await db.execute(stmt)
