"""SQL and callback implementations for the administrator directory and batch ports."""
import asyncio
from dataclasses import dataclass

from app.admin_access.adapters.accounts import identity, provider_subscriptions
from app.admin_access.adapters.role_reconciliation import (
    admin_users_sync_blocked,
    sync_admin_users_for_block_transition,
)
from app.admin_access.domain.account_queries import AccountSummary, UsageRange
from app.db import AsyncSession
from app.db.crud.admin import (
    build_admin_details,
    get_admin_usages,
    get_admins,
    get_admins_count,
    get_admins_simple,
    remove_admins,
    reset_admin_usage,
)
from app.db.models import Admin, AdminStatus
from app.models.admin import AdminDetails, AdminListQuery, AdminSimpleListQuery
from app.models.stats import Period
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger
from app.operation.permissions import PermissionDenied, enforce_permission

logger = get_logger("admin-operation")


class SQLAccountDirectory:
    def __init__(self, db: AsyncSession, admin: AdminDetails | None = None):
        self.db = db
        self.admin = admin

    async def list(self, query: dict, *, include_owner: bool):
        return await get_admins(
            self.db,
            AdminListQuery.model_validate(query),
            return_with_count=True,
            compact=True,
            include_owner=include_owner,
        )

    async def simple(self, query: dict, *, include_owner: bool):
        return await get_admins_simple(
            self.db, AdminSimpleListQuery.model_validate(query), include_owner=include_owner
        )

    async def count(self) -> int:
        return await get_admins_count(self.db)

    def may_read_others(self) -> bool:
        if self.admin is None:
            return False
        try:
            enforce_permission(self.admin, "admins", "read")
        except PermissionDenied:
            return False
        return True

    async def usage(self, account_id: int, query: UsageRange):
        return await get_admin_usages(
            db=self.db,
            admin_id=account_id,
            start=query.start,
            end=query.end,
            period=Period(query.period),
            node_id=query.node_id,
            group_by_node=query.group_by_node,
        )


class SQLAccountBatch:
    def __init__(self, db: AsyncSession, operator: str):
        self.db = db
        self.operator = operator
        self.records: dict[int, Admin] = {}

    async def select(self, ids: list[int]) -> list[AccountSummary]:
        rows = await get_admins(self.db, AdminListQuery(ids=ids, limit=len(ids)))
        self.records = {row.id: row for row in rows}
        return [AccountSummary(identity(row), row.username, row.status) for row in rows]

    def record(self, account_id: int) -> Admin:
        return self.records[account_id]

    async def has_provider_subscriptions(self, ids: list[int]) -> bool:
        return await provider_subscriptions(self.db, ids)

    async def delete(self, ids: list[int]) -> None:
        await remove_admins(self.db, ids)

    async def are_sync_blocked(self, account_id: int) -> bool:
        return await admin_users_sync_blocked(self.record(account_id))

    async def update_status(self, ids: list[int], *, is_disabled: bool) -> None:
        status = AdminStatus.disabled if is_disabled else AdminStatus.active
        for account_id in ids:
            self.record(account_id).status = status
        await self.db.commit()

    async def reset_usage(self, account_id: int) -> None:
        self.records[account_id] = await reset_admin_usage(self.db, db_admin=self.record(account_id))

    async def reconcile(self, account_id: int, was_blocked: bool) -> None:
        await sync_admin_users_for_block_transition(self.db, self.record(account_id), was_blocked)

    def notify_removed(self, username: str) -> None:
        logger.info(f'Admin "{username}" deleted by admin "{self.operator}"')
        asyncio.create_task(notification.remove_admin(username, self.operator))

    def notify_status(self, account_id: int, *, is_disabled: bool) -> None:
        account = self.record(account_id)
        details = build_admin_details(account, include_loaded_metrics=True)
        asyncio.create_task(notification.modify_admin(details, self.operator))
        logger.info(
            f'Admin "{account.username}" bulk {"disabled" if is_disabled else "enabled"} by admin "{self.operator}"'
        )

    def notify_reset(self, account_id: int) -> None:
        account = self.record(account_id)
        details = build_admin_details(account, include_loaded_metrics=True)
        asyncio.create_task(notification.admin_usage_reset(details, self.operator))
        logger.info(f'Admin "{account.username}" usage has been reset by admin "{self.operator}"')


@dataclass
class SQLAccountUsageReset:
    db: AsyncSession
    record: Admin
    operator: str

    def usage_status(self) -> str:
        return self.record.status

    async def reset(self) -> None:
        self.record = await reset_admin_usage(self.db, db_admin=self.record)

    async def reconcile_unlimited(self) -> None:
        await sync_admin_users_for_block_transition(self.db, self.record, was_blocked=True)

    def notify(self) -> AdminDetails:
        logger.info(f'Admin "{self.record.username}" usage has been reset by admin "{self.operator}"')
        details = build_admin_details(self.record, include_loaded_metrics=True)
        asyncio.create_task(notification.admin_usage_reset(details, self.operator))
        return details
