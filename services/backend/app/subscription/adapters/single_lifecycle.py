"""Existing persistence, credential preparation and notification callbacks."""

import asyncio
from collections.abc import Awaitable, Callable

from app.db import AsyncSession
from app.db.crud.subscription import remove_subscription, revoke_subscription_sub
from app.db.models import Subscription
from app.models.admin import AdminDetails
from app.models.proxy import ProxyTable
from app.models.subscription_models import SubscriptionNotificationResponse
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger
from app.subscription.adapters.delivery_runtime import nudge_subscription_reconcile

logger = get_logger("subscription-operation")


class SqlSingleLifecycle:
    def __init__(
        self, db: AsyncSession, row: Subscription, admin: AdminDetails, *,
        project: Callable[..., Awaitable[SubscriptionNotificationResponse]],
        prepare_revoked: Callable[[AsyncSession, Subscription], Awaitable[ProxyTable]],
    ):
        self.db, self.row, self.admin = db, row, admin
        self.project, self.prepare_revoked = project, prepare_revoked
        self.proxy_settings: ProxyTable | None = None

    async def before_delete(self) -> SubscriptionNotificationResponse:
        return await self.project(self.row, include_subscription_url=False)

    async def delete(self) -> None:
        await remove_subscription(self.db, self.row)

    async def withdraw(self, _view: SubscriptionNotificationResponse) -> None:
        await nudge_subscription_reconcile()

    def notify_removed(self, view: SubscriptionNotificationResponse) -> None:
        asyncio.create_task(notification.remove_subscription(view, self.admin))
        logger.info(f'Subscription "{self.row.uuid}" with id "{self.row.uuid}" deleted by admin "{self.admin.username}"')

    async def prepare_rotation(self) -> None:
        self.proxy_settings = await self.prepare_revoked(self.db, self.row)

    async def rotate(self) -> None:
        assert self.proxy_settings is not None
        self.row = await revoke_subscription_sub(db=self.db, db_user=self.row, proxy_settings=self.proxy_settings.dict())

    async def reconcile(self) -> SubscriptionNotificationResponse:
        await nudge_subscription_reconcile()
        return await self.project(self.row)

    def notify_reissued(self, view: SubscriptionNotificationResponse) -> None:
        asyncio.create_task(notification.subscription_access_revoked(view, self.admin))
        logger.info(f'Subscription "{self.row.uuid}" subscription was revoked by admin "{self.admin.username}"')
