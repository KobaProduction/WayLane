"""Existing persistence, credential preparation and notification callbacks."""

import asyncio
from collections.abc import Awaitable, Callable

from app import notification
from app.db import AsyncSession
from app.db.crud.subscription import remove_subscription, revoke_subscription_sub
from app.db.models import Subscription
from app.models.admin import AdminDetails
from app.models.proxy import ProxyTable
from app.models.subscription_models import SubscriptionNotificationResponse
from app.subscription_delivery import remove_subscription as remove_from_nodes
from app.utils.logger import get_logger

logger = get_logger("subscription-operation")


class SqlSingleLifecycle:
    def __init__(
        self, db: AsyncSession, row: Subscription, admin: AdminDetails, *,
        project: Callable[..., Awaitable[SubscriptionNotificationResponse]],
        prepare_revoked: Callable[[AsyncSession, Subscription], Awaitable[ProxyTable]],
        reconcile: Callable[[Subscription], Awaitable[SubscriptionNotificationResponse]],
    ):
        self.db, self.row, self.admin = db, row, admin
        self.project, self.prepare_revoked, self.sync = project, prepare_revoked, reconcile
        self.proxy_settings: ProxyTable | None = None

    async def before_delete(self) -> SubscriptionNotificationResponse:
        return await self.project(self.row, include_subscription_url=False)

    async def delete(self) -> None:
        await remove_subscription(self.db, self.row)

    async def withdraw(self, view: SubscriptionNotificationResponse) -> None:
        await remove_from_nodes(view)

    def notify_removed(self, view: SubscriptionNotificationResponse) -> None:
        asyncio.create_task(notification.remove_subscription(view, self.admin))
        logger.info(f'Subscription "{self.row.uuid}" with id "{self.row.uuid}" deleted by admin "{self.admin.username}"')

    async def prepare_rotation(self) -> None:
        self.proxy_settings = await self.prepare_revoked(self.db, self.row)

    async def rotate(self) -> None:
        assert self.proxy_settings is not None
        self.row = await revoke_subscription_sub(db=self.db, db_user=self.row, proxy_settings=self.proxy_settings.dict())

    async def reconcile(self) -> SubscriptionNotificationResponse:
        return await self.sync(self.row)

    def notify_reissued(self, view: SubscriptionNotificationResponse) -> None:
        asyncio.create_task(notification.subscription_access_revoked(view, self.admin))
        logger.info(f'Subscription "{self.row.uuid}" subscription was revoked by admin "{self.admin.username}"')
