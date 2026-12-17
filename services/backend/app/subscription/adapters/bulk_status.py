"""Scoped ORM, transaction and post-commit side effects for account status changes."""

import asyncio
from collections.abc import Awaitable, Callable, Sequence
from datetime import datetime
from uuid import UUID

from app import notification
from app.db import AsyncSession
from app.db.crud.subscription import load_subscription_attrs
from app.db.models import Subscription, SubscriptionStatus
from app.models.admin import AdminDetails
from app.models.subscription_models import SubscriptionNotificationResponse
from app.subscription.domain.status_changes import AccountState, StatusChange
from app.subscription.entitlements import is_core_managed
from app.subscription_delivery import sync_subscriptions
from app.utils.logger import get_logger

logger = get_logger("subscription-operation")


def _state(row: Subscription) -> AccountState:
    return AccountState(row.uuid, row.status, is_core_managed(row), row.expire, row.data_limit,
                        row.used_traffic, row.on_hold_expire_duration)


def _stage(row: Subscription, change: StatusChange, changed_at: datetime) -> None:
    row.status = SubscriptionStatus(change.target)
    row.last_status_change = changed_at
    if row.status == SubscriptionStatus.on_hold:
        row.edit_at = changed_at


def _notify(view: SubscriptionNotificationResponse, previous: str, admin: AdminDetails) -> None:
    asyncio.create_task(notification.subscription_status_change(view, admin))
    before = getattr(previous, "value", previous)
    after = getattr(view.status, "value", view.status)
    logger.info(f'Subscription "{view.uuid}" status changed from "{before}" to "{after}"')


class SqlSingleAccountStatus:
    def __init__(
        self, db: AsyncSession, row: Subscription, admin: AdminDetails,
        update: Callable[[Subscription], Awaitable[SubscriptionNotificationResponse]],
    ):
        self.db, self.row, self.admin, self.update = db, row, admin, update

    def current(self) -> AccountState:
        return _state(self.row)

    async def persist(self, change: StatusChange, changed_at: datetime) -> None:
        _stage(self.row, change, changed_at)
        await self.db.commit()
        await load_subscription_attrs(self.row, load_admin_role=True)

    async def synchronize(self) -> SubscriptionNotificationResponse:
        return await self.update(self.row)

    def notify(self, view: SubscriptionNotificationResponse, previous: str) -> None:
        _notify(view, previous, self.admin)


class SqlAccountStatus:
    def __init__(
        self, db: AsyncSession, admin: AdminDetails, *, select_visible: Callable[..., Awaitable[list[Subscription]]],
        reload: Callable[..., Awaitable[list[Subscription]]],
        project: Callable[[Subscription], Awaitable[SubscriptionNotificationResponse]],
    ):
        self.db, self.admin = db, admin
        self.select_visible, self.reload, self.project = select_visible, reload, project
        self.rows: dict[UUID | None, Subscription] = {}
        self.views: dict[UUID, SubscriptionNotificationResponse] = {}

    async def visible_for_update(self, ids: Sequence[UUID]) -> list[AccountState]:
        rows = await self.select_visible(self.db, ids, self.admin, load_usage_logs=False, scope_action="update")
        self.rows = {row.uuid: row for row in rows}
        return [_state(row) for row in rows]

    async def persist(self, changes: list[StatusChange], changed_at: datetime) -> None:
        try:
            for change in changes:
                _stage(self.rows[change.uuid], change, changed_at)
            await self.db.commit()
        except Exception:
            await self.db.rollback()
            raise

    async def synchronize(self, ids: list[UUID]) -> list[tuple[UUID, str]]:
        rows = await self.reload(self.db, ids)
        await sync_subscriptions(rows)
        views = [await self.project(row) for row in rows]
        self.views = {view.uuid: view for view in views}
        return [(view.uuid, view.status) for view in views]

    def notify(self, uuid: UUID, previous: str, current: str) -> None:
        _notify(self.views[uuid], previous, self.admin)
