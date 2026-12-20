from datetime import UTC, datetime

from sqlalchemy import and_, case, delete, func, not_, select, update
from sqlalchemy.exc import InvalidRequestError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload, selectinload
from sqlalchemy.orm.exc import DetachedInstanceError

from app.admin_access.domain.account_limits import change_limit, reset_usage
from app.db.crud.general import (
    _build_trunc_expression,
    attach_timezone_to_period_start,
    get_complete_period_start_for_filter,
    to_utc_for_filter,
)
from app.db.models import (
    Admin,
    AdminNotificationReminder,
    AdminPasskey,
    AdminRole,
    AdminUsageLogs,
    APIKey,
    NodeSubscriptionUsage,
    PasskeyChallenge,
    ReminderType,
    Subscription,
    admin_subscription_settings,
)
from app.db.subscription_events import subscription_device_events
from app.models.admin import (
    AdminCreate,
    AdminDetails,
    AdminListQuery,
    AdminModify,
    AdminRoleData,
    AdminSimpleListQuery,
    AdminSimpleSortField,
    AdminSimpleSortOption,
    AdminSortField,
    AdminSortOption,
    AdminStatus,
    hash_password,
)
from app.models.admin_role import RoleLimits
from app.models.stats import Period, SubscriptionUsageStat, SubscriptionUsageStatsList
from app.observability.adapters.logging import get_logger

logger = get_logger("admin-crud")


async def _load_admin_non_role_attrs(
    admin: Admin,
    *,
    load_users: bool = True,
    load_usage_logs: bool = True,
):
    try:
        if load_users:
            await admin.awaitable_attrs.subscriptions
        if load_usage_logs:
            await admin.awaitable_attrs.usage_logs
    except AttributeError:
        pass


def build_admin_details(
    db_admin: Admin,
    *,
    total_users: int | None = None,
    reseted_usage: int | None = None,
    include_loaded_metrics: bool = False,
) -> AdminDetails:
    used_traffic = int(db_admin.used_traffic or 0)
    if include_loaded_metrics:
        total_users, reseted_usage = _loaded_admin_metrics(db_admin, total_users, reseted_usage)
    role = _loaded_admin_role(db_admin)
    return _admin_details(db_admin, used_traffic, total_users, reseted_usage, role)


def _loaded_admin_metrics(
    admin: Admin, total_users: int | None, reseted_usage: int | None
) -> tuple[int | None, int | None]:
    users = admin.total_users if total_users is None else total_users
    usage = admin.reseted_usage if reseted_usage is None else reseted_usage
    return users, usage


def _loaded_admin_role(admin: Admin) -> AdminRoleData | None:
    if "role" not in getattr(admin, "__dict__", {}):
        return None
    try:
        return AdminRoleData.model_validate(admin.role) if admin.role is not None else None
    except DetachedInstanceError, InvalidRequestError:
        return None


def _admin_details(
    admin: Admin, traffic: int, users: int | None, reseted_usage: int | None, role: AdminRoleData | None
) -> AdminDetails:
    return AdminDetails(
        id=admin.id,
        username=admin.username,
        total_users=int(users or 0),
        used_traffic=traffic,
        data_limit=admin.data_limit,
        status=admin.status,
        profile_title=admin.profile_title,
        support_url=admin.support_url,
        custom_variables=admin.custom_variables or [],
        note=admin.note,
        notification_enable=admin.notification_enable,
        sub_template=admin.sub_template,
        lifetime_used_traffic=None if reseted_usage is None else int(reseted_usage or 0) + traffic,
        role=role,
        permission_overrides=RoleLimits.model_validate(admin.permission_overrides)
        if admin.permission_overrides
        else None,
    )


async def load_admin_attrs(
    admin: Admin,
    load_users: bool = True,
    load_usage_logs: bool = True,
    load_role: bool = True,
):
    try:
        if load_users:
            await admin.awaitable_attrs.subscriptions
        if load_usage_logs:
            await admin.awaitable_attrs.usage_logs
        if load_role:
            await admin.awaitable_attrs.role
    except AttributeError:
        pass


def _build_admin_sort_clause(sort_option: AdminSortOption):
    field_map = {
        AdminSortField.username: Admin.username,
        AdminSortField.created_at: Admin.created_at,
        AdminSortField.used_traffic: Admin.used_traffic,
    }
    column = field_map[sort_option.field]
    return column.desc() if sort_option.value.startswith("-") else column.asc()


def _build_admin_simple_sort_clause(sort_option: AdminSimpleSortOption):
    field_map = {
        AdminSimpleSortField.id: Admin.id,
        AdminSimpleSortField.username: Admin.username,
    }
    column = field_map[sort_option.field]
    return column.desc() if sort_option.value.startswith("-") else column.asc()


async def get_admin(
    db: AsyncSession,
    username: str,
    *,
    load_users: bool = True,
    load_usage_logs: bool = True,
    load_role: bool = True,
) -> Admin:
    stmt = select(Admin).where(Admin.username == username)
    if load_role:
        stmt = stmt.options(joinedload(Admin.role))
    admin = (await db.execute(stmt)).unique().scalar_one_or_none()
    if admin:
        await _load_admin_non_role_attrs(admin, load_users=load_users, load_usage_logs=load_usage_logs)
    return admin


async def create_admin(db: AsyncSession, admin: AdminCreate) -> Admin:
    """
    Creates a new admin in the database.

    Args:
        db (AsyncSession): Database session.
        admin (AdminCreate): The admin creation data.

    Returns:
        Admin: The created admin object.
    """
    db_admin = Admin(**admin.model_dump(exclude={"password"}), hashed_password=await hash_password(admin.password))
    db.add(db_admin)
    await db.commit()
    await db.refresh(db_admin)
    await load_admin_attrs(db_admin)
    return db_admin


async def update_admin(db: AsyncSession, db_admin: Admin, modified_admin: AdminModify) -> Admin:
    """
    Updates an admin's details.

    Args:
        db (AsyncSession): Database session.
        dbadmin (Admin): The admin object to be updated.
        modified_admin (AdminModify): The modified admin data.

    Returns:
        Admin: The updated admin object.
    """
    await _apply_admin_status_and_limit(db, db_admin, modified_admin)
    if modified_admin.password is not None:
        db_admin.hashed_password = await hash_password(modified_admin.password)
        db_admin.password_reset_at = datetime.now(UTC)
    _apply_admin_profile(db_admin, modified_admin)

    await db.commit()
    await db.refresh(db_admin)
    await load_admin_attrs(db_admin)
    return db_admin


async def _apply_admin_status_and_limit(db: AsyncSession, db_admin: Admin, modified_admin: AdminModify) -> None:
    if modified_admin.status is not None and modified_admin.status != db_admin.status:
        db_admin.status = modified_admin.status
        db_admin.last_status_change = datetime.now(UTC)
    if modified_admin.data_limit is not None:
        change = change_limit(requested=modified_admin.data_limit, used=db_admin.used_traffic, status=db_admin.status)
        db_admin.data_limit = change.data_limit
        if db_admin.status != change.status:
            db_admin.status = AdminStatus(change.status)
            db_admin.last_status_change = datetime.now(UTC)
        # Re-arm warnings above current usage under the new ceiling.
        await delete_admin_notification_reminders(db, db_admin.id, ReminderType.data_usage, change.used_percent)


def _apply_admin_profile(db_admin: Admin, modified_admin: AdminModify) -> None:
    if modified_admin.role_id is not None:
        db_admin.role_id = modified_admin.role_id
    if modified_admin.permission_overrides is not None:
        db_admin.permission_overrides = modified_admin.permission_overrides.model_dump()
    if modified_admin.sub_template is not None:
        db_admin.sub_template = modified_admin.sub_template
    if modified_admin.support_url is not None:
        db_admin.support_url = modified_admin.support_url
    if modified_admin.profile_title is not None:
        db_admin.profile_title = modified_admin.profile_title
    if modified_admin.custom_variables is not None:
        db_admin.custom_variables = [variable.model_dump() for variable in modified_admin.custom_variables]
    if modified_admin.note is not None:
        db_admin.note = modified_admin.note
    if modified_admin.notification_enable is not None:
        db_admin.notification_enable = modified_admin.notification_enable.model_dump()


async def _remove_subscription_integrations(db: AsyncSession, admin_ids: list[int]) -> None:
    await db.execute(delete(admin_subscription_settings).where(admin_subscription_settings.c.admin_id.in_(admin_ids)))
    await db.execute(delete(subscription_device_events).where(subscription_device_events.c.admin_id.in_(admin_ids)))


async def remove_admin(db: AsyncSession, dbadmin: Admin) -> None:
    """
    Removes an admin from the database.

    Args:
        db (AsyncSession): Database session.
        dbadmin (Admin): The admin object to be removed.
    """
    await db.execute(delete(APIKey).where(APIKey.admin_id == dbadmin.id))
    await db.execute(delete(PasskeyChallenge).where(PasskeyChallenge.admin_id == dbadmin.id))
    await _remove_subscription_integrations(db, [dbadmin.id])
    await db.delete(dbadmin)
    await db.commit()


async def get_admin_by_id(
    db: AsyncSession,
    id: int,
    *,
    load_users: bool = True,
    load_usage_logs: bool = True,
    load_role: bool = True,
) -> Admin:
    stmt = select(Admin).where(Admin.id == id)
    if load_role:
        stmt = stmt.options(joinedload(Admin.role))
    admin = (await db.execute(stmt)).unique().scalar_one_or_none()
    if admin:
        await _load_admin_non_role_attrs(admin, load_users=load_users, load_usage_logs=load_usage_logs)
    return admin


async def get_admins(
    db: AsyncSession,
    query: AdminListQuery,
    return_with_count: bool = False,
    compact: bool = False,
    include_owner: bool = True,
    load_role: bool = True,
) -> list[Admin] | tuple[list[Admin], int, int, int, int]:
    """Fetch one authorized admin page and optionally its unpaginated status counts."""
    filters = _admin_directory_filters(query.ids, query.usernames, query.username, include_owner)
    counts = await _admin_directory_counts(db, filters) if return_with_count else None
    stmt = _admin_page_selection(compact=compact, load_role=load_role).where(*filters)
    if query.sort:
        stmt = stmt.order_by(*[_build_admin_sort_clause(option) for option in query.sort])
    result = (await db.execute(_admin_page_window(stmt, query))).unique()
    if compact:
        admins = [
            build_admin_details(admin, total_users=users, reseted_usage=usage) for admin, users, usage in result.all()
        ]
    else:
        admins = list(result.scalars().all())
    return (admins, *counts) if counts is not None else admins


def _admin_directory_filters(ids, usernames, search: str | None, include_owner: bool) -> list:
    filters = []
    if ids:
        filters.append(Admin.id.in_(ids))
    if usernames:
        filters.append(Admin.username.in_(usernames))
    if search:
        filters.append(Admin.username.ilike(f"%{search}%"))
    if not include_owner:
        filters.append(Admin.role.has(AdminRole.is_owner.is_(False)))
    return filters


async def _admin_directory_counts(db: AsyncSession, conditions: list) -> tuple[int, int, int, int]:
    stmt = select(
        func.count(Admin.id).label("total"),
        func.sum(case((Admin.status == AdminStatus.active, 1), else_=0)).label("active"),
        func.sum(case((Admin.status == AdminStatus.disabled, 1), else_=0)).label("disabled"),
        func.sum(case((Admin.status == AdminStatus.limited, 1), else_=0)).label("limited"),
    ).where(*conditions)
    row = (await db.execute(stmt)).one()
    return row.total or 0, row.active or 0, row.disabled or 0, row.limited or 0


def _admin_page_selection(*, compact: bool, load_role: bool):
    stmt = _compact_admin_projection() if compact else select(Admin)
    if load_role:
        stmt = stmt.options(selectinload(Admin.role))
    if not compact:
        stmt = stmt.options(selectinload(Admin.subscriptions), selectinload(Admin.usage_logs))
    return stmt


def _compact_admin_projection():
    users = _admin_user_count_subquery()
    usage = _admin_usage_reset_subquery()
    return (
        select(
            Admin,
            func.coalesce(users.c.total_users, 0).label("total_users"),
            func.coalesce(usage.c.reseted_usage, 0).label("reseted_usage"),
        )
        .outerjoin(users, users.c.admin_id == Admin.id)
        .outerjoin(usage, usage.c.admin_id == Admin.id)
    )


def _admin_user_count_subquery():
    return (
        select(Subscription.admin_id.label("admin_id"), func.count(Subscription.uuid).label("total_users"))
        .group_by(Subscription.admin_id)
        .subquery()
    )


def _admin_usage_reset_subquery():
    return (
        select(
            AdminUsageLogs.admin_id,
            func.coalesce(func.sum(AdminUsageLogs.used_traffic_at_reset), 0).label("reseted_usage"),
        )
        .group_by(AdminUsageLogs.admin_id)
        .subquery()
    )


def _admin_page_window(stmt, query: AdminSimpleListQuery | AdminListQuery):
    if query.offset is not None:
        stmt = stmt.offset(query.offset)
    if query.limit is not None:
        stmt = stmt.limit(query.limit)
    return stmt


async def directory_username(db: AsyncSession, admin_id: int, *, include_owner: bool) -> str | None:
    filters = _admin_directory_filters([admin_id], None, None, include_owner)
    return await db.scalar(select(Admin.username).where(*filters))


async def get_admins_simple(
    db: AsyncSession,
    query: AdminSimpleListQuery,
    include_owner: bool = True,
) -> tuple[list[tuple[int, str]], int]:
    """Fetch lightweight admin IDs with the authorized count before pagination."""
    filters = _admin_directory_filters(query.ids, query.usernames, query.search, include_owner)
    stmt = select(Admin.id, Admin.username).where(*filters)
    if query.sort:
        stmt = stmt.order_by(*[_build_admin_simple_sort_clause(option) for option in query.sort])
    total = (await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar() or 0
    stmt = stmt.limit(10000) if query.all else _admin_page_window(stmt, query)
    return (await db.execute(stmt)).all(), total


async def get_active_admins_with_data_limit(
    db: AsyncSession,
    *,
    threshold: int | None = None,
    admin_ids: list[int] | None = None,
) -> list[Admin]:
    """Return active admins with a finite data_limit, used by warning-threshold checks."""
    stmt = select(Admin).where(
        Admin.status == AdminStatus.active,
        Admin.data_limit.isnot(None),
        Admin.data_limit > 0,
    )

    if threshold is not None:
        stmt = stmt.where(Admin.used_traffic >= (Admin.data_limit * (threshold / 100)))

    if admin_ids is not None:
        if not admin_ids:
            return []
        stmt = stmt.where(Admin.id.in_(admin_ids))

    return list((await db.execute(stmt)).scalars().all())


async def get_usage_percentage_reached_admins(
    db: AsyncSession,
    percentage: int,
    admin_ids: list[int] | None = None,
) -> list[Admin]:
    """Get active admins who reached a usage threshold and have no reminder for that threshold."""
    if admin_ids is not None and not admin_ids:
        return []

    stmt = (
        select(Admin)
        .options(selectinload(Admin.role))
        .where(
            Admin.status == AdminStatus.active,
            Admin.data_limit.isnot(None),
            Admin.data_limit > 0,
            (Admin.used_traffic * 100) >= (Admin.data_limit * percentage),
            not_(_existing_usage_reminder(percentage)),
        )
    )

    if admin_ids is not None:
        stmt = stmt.where(Admin.id.in_(admin_ids))

    return list((await db.execute(stmt)).scalars().all())


def _existing_usage_reminder(percentage: int):
    return (
        select(AdminNotificationReminder.admin_id)
        .where(
            AdminNotificationReminder.admin_id == Admin.id,
            AdminNotificationReminder.type == ReminderType.data_usage,
            AdminNotificationReminder.threshold == percentage,
        )
        .exists()
    )


async def bulk_create_admin_notification_reminders(db: AsyncSession, reminder_data: list[dict]) -> list[dict]:
    """Bulk-insert admin reminder rows after successful sends."""
    if not reminder_data:
        return []

    first = _unique_reminder_data(reminder_data)
    existing = await _lock_and_load_existing_reminders(db, first)
    inserted_data = [data for key, data in first.items() if key not in existing]
    if inserted_data:
        db.add_all([AdminNotificationReminder(**data) for data in inserted_data])
        await db.commit()
    return inserted_data


def _unique_reminder_data(reminder_data: list[dict]) -> dict[tuple, dict]:
    first = {}
    for data in reminder_data:
        first.setdefault((data["admin_id"], data["type"], data["threshold"]), data)
    return first


async def _lock_and_load_existing_reminders(db: AsyncSession, reminders: dict[tuple, dict]) -> set[tuple]:
    admin_ids = {key[0] for key in reminders}
    types = {key[1] for key in reminders}
    # Serialize reminder checks and insertion with other writers touching those admins.
    await db.execute(select(Admin.id).where(Admin.id.in_(list(admin_ids))).with_for_update())
    stmt = select(AdminNotificationReminder).where(
        AdminNotificationReminder.admin_id.in_(list(admin_ids)),
        AdminNotificationReminder.type.in_(list(types)),
    )
    result = await db.execute(stmt)
    return {(r.admin_id, r.type, r.threshold) for r in result.scalars().all()}


async def create_admin_notification_reminder_if_absent(
    db: AsyncSession,
    admin_id: int,
    reminder_type: ReminderType,
    threshold: int = 0,
) -> bool:
    """Create an admin reminder row and return whether this call claimed it."""
    existing_reminder_id = await db.scalar(
        select(AdminNotificationReminder.id)
        .where(
            AdminNotificationReminder.admin_id == admin_id,
            AdminNotificationReminder.type == reminder_type,
            AdminNotificationReminder.threshold == threshold,
        )
        .limit(1)
    )
    if existing_reminder_id is not None:
        return False

    db.add(AdminNotificationReminder(admin_id=admin_id, type=reminder_type, threshold=threshold))
    await db.commit()
    return True


async def delete_admin_notification_reminders(
    db: AsyncSession,
    admin_id: int,
    reminder_type: ReminderType,
    above_threshold: float | None = None,
) -> None:
    """Delete persisted admin reminders for a specific type (used when re-arming thresholds).

    With above_threshold, only reminders for higher thresholds are deleted.
    """
    conditions = [AdminNotificationReminder.admin_id == admin_id, AdminNotificationReminder.type == reminder_type]
    if above_threshold is not None:
        conditions.append(AdminNotificationReminder.threshold > above_threshold)
    await db.execute(delete(AdminNotificationReminder).where(*conditions))


async def get_active_to_limited_admins(db: AsyncSession) -> list[Admin]:
    """Return ALL active admins that have exceeded their data_limit (for status flip)."""
    stmt = (
        select(Admin)
        .options(selectinload(Admin.role))
        .where(
            Admin.status == AdminStatus.active,
            Admin.data_limit.isnot(None),
            Admin.data_limit > 0,
            Admin.used_traffic >= Admin.data_limit,
        )
    )
    return list((await db.execute(stmt)).scalars().all())


async def get_limited_admin_ids_with_user_sync(db: AsyncSession) -> set[int]:
    """Return IDs of currently limited admins that have disconnect_users_when_limited=True.
    Used to exclude their users from node sync — avoids loading relationships."""
    stmt = (
        select(Admin.id)
        .join(AdminRole, Admin.role_id == AdminRole.id)
        .where(
            Admin.status == AdminStatus.limited,
            AdminRole.disconnect_users_when_limited.is_(True),
        )
    )
    result = await db.execute(stmt)
    return set(result.scalars().all())


async def update_admin_status(db: AsyncSession, db_admin: Admin, new_status: AdminStatus) -> Admin:
    """
    Update an admin's status and record the transition time.

    Args:
        db: Database session.
        db_admin: The admin to update.
        new_status: The new status to set.

    Returns:
        Admin: The updated admin object.
    """
    db_admin.status = new_status
    db_admin.last_status_change = datetime.now(UTC)
    await db.commit()
    await db.refresh(db_admin)
    await load_admin_attrs(db_admin)
    return db_admin


async def reset_admin_usage(db: AsyncSession, db_admin: Admin) -> Admin:
    """
    Retrieves an admin's usage by their username.
    Args:
        db (AsyncSession): Database session.
        db_admin (Admin): The admin object to be updated.
    Returns:
        Admin: The updated admin.
    """
    await delete_admin_notification_reminders(db, db_admin.id, ReminderType.data_usage)

    plan = reset_usage(used=db_admin.used_traffic, status=db_admin.status)
    if plan is None:
        await db.commit()
        return db_admin

    db.add(AdminUsageLogs(admin_id=db_admin.id, used_traffic_at_reset=plan.archived_bytes))
    db_admin.used_traffic = 0

    if db_admin.status != plan.status:
        db_admin.status = AdminStatus(plan.status)
        db_admin.last_status_change = datetime.now(UTC)

    await db.commit()
    await db.refresh(db_admin)
    await db.refresh(db_admin, attribute_names=["usage_logs"])
    await load_admin_attrs(db_admin)
    return db_admin


async def get_admin_usages(
    db: AsyncSession,
    admin_id: int | None,
    start: datetime,
    end: datetime,
    period: Period,
    node_id: int | None = None,
    group_by_node: bool = False,
) -> SubscriptionUsageStatsList:
    """
    Retrieves aggregated usage data for an admin's users within a specified time range,
    grouped by the specified time period.
    Groups data by periods in the timezone of the start/end parameters.

    Args:
        db (AsyncSession): Database session for querying.
        admin_id (int | None): Admin ID to filter users by. If None, include all admins.
        start (datetime): Start of the period (with timezone).
        end (datetime): End of the period (with timezone).
        period (Period): Time period to group by ('minute', 'hour', 'day', 'month').
        node_id (Optional[int]): Filter results by specific node ID if provided.

    Returns:
        SubscriptionUsageStatsList: Aggregated usage data for each period.
    """
    truncation = _build_trunc_expression(db, period, NodeSubscriptionUsage.created_at, start=start)
    conditions = _admin_usage_conditions(admin_id, node_id, start, end, period)
    dialect = db.bind.dialect.name
    stmt = _admin_usage_statement(truncation, conditions, group_by_node)
    result = await db.execute(stmt)
    fallback_node = -1 if node_id is None else node_id
    stats = _group_admin_usage_rows(result.mappings(), fallback_node, start.tzinfo, dialect)
    return SubscriptionUsageStatsList(period=period, start=start, end=end, stats=stats)


def _admin_usage_conditions(admin_id: int | None, node_id: int | None, start, end, period: Period):
    # Filter naive UTC database timestamps from the first complete bucket.
    conditions = [
        NodeSubscriptionUsage.created_at >= get_complete_period_start_for_filter(start, period),
        NodeSubscriptionUsage.created_at < to_utc_for_filter(end),
    ]
    if admin_id is not None:
        conditions.append(Subscription.admin_id == admin_id)
    if node_id is not None:
        conditions.append(NodeSubscriptionUsage.node_id == node_id)
    return conditions


def _admin_usage_statement(truncation, conditions, group_by_node: bool):
    columns = [truncation.label("period_start")]
    groups = [truncation]
    if group_by_node:
        columns.append(func.coalesce(NodeSubscriptionUsage.node_id, 0).label("node_id"))
        groups.append(NodeSubscriptionUsage.node_id)
    columns.append(func.sum(NodeSubscriptionUsage.used_traffic).label("total_traffic"))
    return (
        select(*columns)
        .select_from(NodeSubscriptionUsage)
        .join(Subscription, Subscription.uuid == NodeSubscriptionUsage.subscription_uuid)
        .where(and_(*conditions))
        .group_by(*groups)
        .order_by(truncation)
    )


def _group_admin_usage_rows(rows, fallback_node: int, timezone, dialect: str) -> dict:
    stats = {}
    for row in rows:
        details = dict(row)
        node_id = details.pop("node_id", fallback_node)
        attach_timezone_to_period_start(details, timezone, dialect)
        stats.setdefault(node_id, []).append(SubscriptionUsageStat(**details))
    return stats


async def update_owner_password(db: AsyncSession, owner: Admin, new_password: str) -> Admin:
    """Reset the owner's password. All DB work stays in the CRUD layer."""
    owner.hashed_password = await hash_password(new_password)
    owner.password_reset_at = datetime.now(UTC)
    await db.commit()
    await db.refresh(owner)
    await load_admin_attrs(owner)
    return owner


async def get_owner(db: AsyncSession) -> Admin | None:
    """Return the owner admin (role_id=1), or None if not found."""
    return (await db.execute(select(Admin).where(Admin.role_id == 1))).scalar_one_or_none()


async def owner_exists(db: AsyncSession) -> bool:
    """Return whether at least one owner admin exists."""
    return (await db.execute(select(func.count(Admin.id)).where(Admin.role_id == 1))).scalar_one() > 0


class OwnerUpgradeError(Exception):
    def __init__(self, detail: str):
        super().__init__(detail)
        self.detail = detail


async def upgrade_admin_to_owner(db: AsyncSession, username: str) -> Admin:
    """Promote an existing admin to owner."""
    target_admin = (await db.execute(select(Admin).where(Admin.username == username))).scalar_one_or_none()
    if target_admin is None:
        raise OwnerUpgradeError("admin not found")

    target_admin.role_id = 1
    await db.commit()
    await db.refresh(target_admin)
    await load_admin_attrs(target_admin)
    return target_admin


async def get_admins_count(db: AsyncSession) -> int:
    """
    Retrieves the total count of admins.

    Args:
        db (AsyncSession): Database session.

    Returns:
        int: The total number of admins.
    """
    count = (await db.execute(select(func.count(Admin.id)))).scalar_one()
    return count


async def remove_admins(db: AsyncSession, admin_ids: list[int]) -> None:
    """
    Removes multiple admins from the database by ID.

    Args:
        db (AsyncSession): Database session.
        admin_ids (list[int]): List of admin IDs to remove.
    """
    if not admin_ids:
        return

    # SQLite runs without foreign key enforcement, so ON DELETE CASCADE never fires there, and it can hand
    # a freed id to the next admin. Delete every admin-owned row here, or a leftover passkey signs in as
    # whoever gets the id next.
    await db.execute(update(Subscription).where(Subscription.admin_id.in_(admin_ids)).values(admin_id=None))
    await db.execute(delete(APIKey).where(APIKey.admin_id.in_(admin_ids)))
    await db.execute(delete(AdminPasskey).where(AdminPasskey.admin_id.in_(admin_ids)))
    await db.execute(delete(PasskeyChallenge).where(PasskeyChallenge.admin_id.in_(admin_ids)))
    await db.execute(delete(AdminNotificationReminder).where(AdminNotificationReminder.admin_id.in_(admin_ids)))
    await db.execute(delete(AdminUsageLogs).where(AdminUsageLogs.admin_id.in_(admin_ids)))
    await _remove_subscription_integrations(db, admin_ids)
    await db.execute(delete(Admin).where(Admin.id.in_(admin_ids)))
    await db.commit()
