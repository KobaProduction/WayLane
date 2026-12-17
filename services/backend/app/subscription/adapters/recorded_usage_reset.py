"""Reuse the atomic reset/receipt storage and existing post-commit effects."""

import asyncio
from collections.abc import Awaitable, Callable
from uuid import UUID

from app.db import AsyncSession
from app.db.crud.subscription import reset_subscription_data_usage, reset_subscription_data_usage_once
from app.db.models import Subscription
from app.models.admin import AdminDetails
from app.models.subscription_models import SubscriptionNotificationResponse
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger
from app.subscription.adapters.delivery_runtime import nudge_subscription_reconcile
from app.xray_admission_projection.adapters import managed_xray_admission
from config import usage_settings

logger = get_logger("subscription-operation")


class SqlRecordedUsageReset:
    def __init__(
        self, db: AsyncSession, row: Subscription, admin: AdminDetails, *,
        clean_chart_data: bool | None,
        require: Callable[..., None],
        project: Callable[[Subscription], Awaitable[SubscriptionNotificationResponse]],
    ):
        self.db, self.row, self.admin = db, row, admin
        self.clean_chart_data, self.require, self.project = clean_chart_data, require, project

    def require_authority(self, *, core_policy: bool) -> None:
        self.require(self.row, core_policy=core_policy)

    def status(self) -> str:
        return self.row.status

    async def store(self, operation_uuid: UUID | None) -> bool:
        clean = usage_settings.reset_user_usage_clean_chart_data if self.clean_chart_data is None else self.clean_chart_data
        if operation_uuid is not None:
            return await reset_subscription_data_usage_once(
                self.db, self.row, operation_uuid, clean_chart_data=clean, admission=managed_xray_admission,
            )
        self.row = await reset_subscription_data_usage(
            db=self.db, db_user=self.row, clean_chart_data=clean, admission=managed_xray_admission,
        )
        return True

    async def reconcile(self) -> SubscriptionNotificationResponse:
        await nudge_subscription_reconcile()
        return await self.project(self.row)

    def notify(self, view: SubscriptionNotificationResponse, *, status_changed: bool) -> None:
        if status_changed:
            asyncio.create_task(notification.subscription_status_change(view, self.admin))
        asyncio.create_task(notification.reset_subscription_data_usage(view, self.admin))
        logger.info(f'Subscription "{self.row.uuid}" usage was reset by admin "{self.admin.username}"')
