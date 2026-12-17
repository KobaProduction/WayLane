"""HTTP/CLI composition adapters for account changes (no credentials cross the port)."""
import asyncio
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.admin_access.adapters.role_reconciliation import (
    admin_users_sync_blocked,
    sync_admin_users_for_block_transition,
)
from app.admin_access.domain.accounts import AccountActor, AccountIdentity, DuplicateAccount
from app.db import AsyncSession
from app.db.crud.admin import build_admin_details, create_admin, remove_admin, update_admin
from app.db.models import Admin, Subscription
from app.models.admin import AdminCreate, AdminDetails, AdminModify
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger

logger = get_logger("admin-operation")


def identity(record: Admin) -> AccountIdentity:
    return AccountIdentity(record.id, record.role_id)


def actor(admin: AdminDetails) -> AccountActor:
    return AccountActor(admin.id, admin.is_owner)


async def provider_subscriptions(db: AsyncSession, admin_ids: list[int]) -> bool:
    if not admin_ids:
        return False
    # Match the existing lock order and transaction: provider creation references
    # these same Admin rows. SQLite ignores FOR UPDATE, PostgreSQL serializes it.
    await db.execute(
        select(Admin.id).where(Admin.id.in_(sorted(set(admin_ids)))).order_by(Admin.id).with_for_update(of=Admin)
    )
    result = await db.execute(select(Subscription.uuid).where(Subscription.admin_id.in_(admin_ids)).limit(1))
    return result.scalar_one_or_none() is not None


@dataclass
class SQLAccountCreation:
    db: AsyncSession
    request: AdminCreate = field(repr=False)
    operator: str
    record: Admin = field(init=False, repr=False)

    async def insert(self) -> None:
        try:
            self.record = await create_admin(self.db, self.request)
        except IntegrityError as exc:
            await self.db.rollback()
            raise DuplicateAccount("Admin already exists") from exc

    def notify_created(self) -> None:
        logger.info(f'New admin "{self.record.username}" with id "{self.record.id}" added by admin "{self.operator}"')
        details = build_admin_details(self.record, include_loaded_metrics=True)
        asyncio.create_task(notification.create_admin(details, self.operator))


@dataclass
class SQLAccountModification:
    db: AsyncSession
    record: Admin = field(repr=False)
    request: AdminModify = field(repr=False)
    operator: str
    view: AdminDetails = field(init=False, repr=False)

    async def sync_blocked(self) -> bool:
        return await admin_users_sync_blocked(self.record)

    async def update(self) -> None:
        self.record = await update_admin(self.db, self.record, self.request)

    async def reconcile(self, was_blocked: bool) -> None:
        await sync_admin_users_for_block_transition(self.db, self.record, was_blocked)

    def notify_modified(self) -> None:
        logger.info(f'Admin "{self.record.username}" with id "{self.record.id}" modified by admin "{self.operator}"')
        self.view = build_admin_details(self.record, include_loaded_metrics=True)
        asyncio.create_task(notification.modify_admin(self.view, self.operator))


@dataclass
class SQLAccountRemoval:
    db: AsyncSession
    record: Admin = field(repr=False)
    operator: str | None

    async def has_provider_subscriptions(self) -> bool:
        return await provider_subscriptions(self.db, [self.record.id])

    async def delete(self) -> None:
        await remove_admin(self.db, self.record)

    def notify_removed(self) -> None:
        if self.operator is not None:
            logger.info(f'Admin "{self.record.username}" with id "{self.record.id}" deleted by admin "{self.operator}"')
            asyncio.create_task(notification.remove_admin(self.record.username, self.operator))
