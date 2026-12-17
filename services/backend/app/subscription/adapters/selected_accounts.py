"""ORM and post-commit runtime adapters for selected-account lifecycle use cases."""

import asyncio
from collections.abc import Awaitable, Callable
from typing import Literal
from uuid import UUID

from app.db import AsyncSession
from app.db.crud.subscription import (
    bulk_reset_subscription_data_usage,
    bulk_revoke_subscription_sub,
    remove_subscriptions,
)
from app.db.models import Subscription
from app.models.admin import AdminDetails
from app.models.proxy import ProxyTable
from app.models.subscription_models import SubscriptionNotificationResponse
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger
from app.subscription.adapters.delivery_runtime import nudge_subscription_reconcile
from app.subscription.application.selected_accounts import AccountRef, AccountView
from app.subscription.domain.entitlement import is_core_managed
from app.xray_admission_projection.adapters import managed_xray_admission
from config import usage_settings

logger = get_logger("subscription-operation")


class SqlSelectedAccounts:
    def __init__(
        self, db: AsyncSession, admin: AdminDetails, *, select_visible: Callable[..., Awaitable[list[Subscription]]],
        project: Callable[..., Awaitable[SubscriptionNotificationResponse]],
        rotated_settings: Callable[[AsyncSession, Subscription], Awaitable[ProxyTable]],
    ):
        self.db, self.admin = db, admin
        self.select_visible, self.project, self.rotated_settings = select_visible, project, rotated_settings
        self.rows: list[Subscription] = []
        self.views: dict[UUID, SubscriptionNotificationResponse] = {}

    async def select(self, ids: list[UUID], action: str) -> list[AccountRef]:
        self.rows = await self.select_visible(
            self.db, ids, self.admin, load_usage_logs=action == "delete", scope_action=action,
            lock_status=action in {"revoke_sub", "reset_usage"},
        )
        return [AccountRef(row.uuid, row.status, action == "reset_usage" and is_core_managed(row)) for row in self.rows]

    async def snapshot_before_delete(self) -> None:
        self.views = {row.uuid: await self.project(row, include_subscription_url=False) for row in self.rows}

    async def delete(self) -> None:
        await remove_subscriptions(self.db, self.rows)
        if self.rows:
            await nudge_subscription_reconcile()

    async def removed(self, uuid: UUID) -> None:
        user = self.views[uuid]
        asyncio.create_task(notification.remove_subscription(user, self.admin))
        logger.info(f'Subscription "{uuid}" with id "{uuid}" deleted by admin "{self.admin.username}"')

    async def reset_usage(self) -> None:
        self.rows = await bulk_reset_subscription_data_usage(
            self.db, self.rows, clean_chart_data=usage_settings.reset_user_usage_clean_chart_data,
            admission=managed_xray_admission,
        )

    async def rotate_access(self) -> None:
        settings = {row.uuid: (await self.rotated_settings(self.db, row)).dict() for row in self.rows}
        self.rows = await bulk_revoke_subscription_sub(self.db, self.rows, proxy_settings_by_subscription_uuid=settings)

    async def sync_and_project(self) -> list[AccountView]:
        if self.rows:
            await nudge_subscription_reconcile()
        views = [await self.project(row) for row in self.rows]
        self.views = {view.uuid: view for view in views}
        return [AccountView(view.uuid, view.status) for view in views]

    def notify(self, uuid: UUID, kind: Literal["status", "reset", "revoked"]) -> None:
        user = self.views[uuid]
        if kind == "status":
            asyncio.create_task(notification.subscription_status_change(user, self.admin))
        elif kind == "reset":
            asyncio.create_task(notification.reset_subscription_data_usage(user, self.admin))
            logger.info(f'Subscription "{uuid}" usage was reset by admin "{self.admin.username}"')
        else:
            asyncio.create_task(notification.subscription_access_revoked(user, self.admin))
            logger.info(f'Subscription "{uuid}" subscription was revoked by admin "{self.admin.username}"')
