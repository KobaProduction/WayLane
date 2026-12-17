"""SQL/member-dispatch adapters for administrator-owned disconnection policies."""
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from uuid import UUID

from app.admin_access.domain.disconnect import DisconnectRules
from app.db import AsyncSession
from app.db.crud.admin import get_active_to_limited_admins, update_admin_status
from app.db.crud.subscription import get_admin_subscriptions_for_node_sync, get_role_subscriptions_for_node_sync
from app.db.models import Admin, AdminStatus, Subscription, SubscriptionStatus


async def admin_rules(admin: Admin) -> DisconnectRules:
    role = admin.__dict__.get("role")
    if role is None:
        try:
            role = await admin.awaitable_attrs.role
        except AttributeError:
            role = None
    return DisconnectRules(bool(role and role.disconnect_users_when_limited), bool(role and role.disconnect_users_when_disabled))


@dataclass
class MemberDispatch:
    rows: list[Subscription]
    remove: Callable
    restore: Callable

    @property
    def size(self) -> int:
        return len(self.rows)

    @property
    def last_uuid(self) -> UUID:
        return self.rows[-1].uuid

    async def dispatch(self, *, blocked: bool, wait: bool) -> None:
        send = self.remove if blocked else self.restore
        if wait:
            await send(self.rows, await_dispatch=True)
        else:
            await send(self.rows)


@dataclass
class SQLAdminMembers:
    db: AsyncSession
    admin: Admin
    remove: Callable
    restore: Callable
    blocked_for: Callable[[Admin], Awaitable[bool]]

    async def blocked(self) -> bool:
        return await self.blocked_for(self.admin)

    async def members(self, *, blocked: bool) -> MemberDispatch:
        if blocked:
            rows = await get_admin_subscriptions_for_node_sync(
                self.db, self.admin.id, statuses=[SubscriptionStatus.active, SubscriptionStatus.on_hold]
            )
        else:
            rows = await get_admin_subscriptions_for_node_sync(self.db, self.admin.id)
        return MemberDispatch(rows, self.remove, self.restore)


@dataclass
class SQLRoleMembers:
    db: AsyncSession
    role_id: int
    remove: Callable
    restore: Callable

    async def page(self, statuses: list[str], after: UUID | None, limit: int) -> MemberDispatch:
        rows = await get_role_subscriptions_for_node_sync(
            self.db,
            self.role_id,
            [AdminStatus(status) for status in statuses],
            after_subscription_uuid=after,
            limit=limit,
        )
        return MemberDispatch(rows, self.remove, self.restore)


class SQLAdminLimitSweep:
    def __init__(self, db: AsyncSession, logger, reconcile: Callable[[AsyncSession, Admin, bool], Awaitable[int]]):
        self.db = db
        self.logger = logger
        self.reconcile = reconcile
        self.accounts: dict[int, Admin] = {}

    async def exceeded(self) -> list[int]:
        self.accounts = {row.id: row for row in await get_active_to_limited_admins(self.db)}
        return list(self.accounts)

    async def limit(self, admin_id: int) -> None:
        await update_admin_status(self.db, self.accounts[admin_id], AdminStatus.limited)

    def log_limited(self, admin_id: int) -> None:
        if self.logger:
            self.logger.info(f'Admin "{self.accounts[admin_id].username}" status changed to limited')

    async def disconnect(self, admin_id: int) -> int:
        return await self.reconcile(self.db, self.accounts[admin_id], False)

    def log_disconnected(self, admin_id: int, count: int) -> None:
        if self.logger:
            self.logger.info(f'Admin "{self.accounts[admin_id].username}" removed {count} users from nodes')
