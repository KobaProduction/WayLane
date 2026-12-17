"""Orchestrated subscription commands at the administrator's outer boundary."""
import asyncio
from collections.abc import Awaitable, Callable

from app.admin_access.adapters.accounts import provider_subscriptions
from app.db import AsyncSession
from app.db.crud.bulk import activate_all_disabled_users, disable_all_active_users
from app.db.crud.subscription import get_admin_subscriptions_for_node_sync, get_subscriptions, remove_subscriptions
from app.db.models import Admin, Subscription
from app.models.admin import AdminDetails
from app.models.subscription_models import SubscriptionListQuery, SubscriptionNotificationResponse
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger
from app.subscription.adapters.delivery_runtime import nudge_subscription_reconcile

logger = get_logger("admin-operation")


class SQLManagedSubscriptions:
    def __init__(
        self,
        db: AsyncSession,
        account: Admin,
        actor: AdminDetails,
        *,
        sync: Callable[[list[Subscription]], Awaitable[None]],
        serialize: Callable[[Subscription], Awaitable[SubscriptionNotificationResponse]],
    ):
        self.db = db
        self.account = account
        self.actor = actor
        self.sync = sync
        self.serialize = serialize
        self.rows: list[Subscription] = []
        self.removed: list[SubscriptionNotificationResponse] = []

    async def has_provider_subscriptions(self) -> bool:
        return await provider_subscriptions(self.db, [self.account.id])

    async def set_status(self, *, activate: bool) -> None:
        change = activate_all_disabled_users if activate else disable_all_active_users
        await change(db=self.db, admin=self.account)

    async def sync_status(self) -> None:
        await self.sync(await get_admin_subscriptions_for_node_sync(self.db, self.account.id))

    def log_status(self, *, activate: bool) -> None:
        status = "activated" if activate else "disabled"
        logger.info(f'Admin "{self.account.username}" users has been {status} by admin "{self.actor.username}"')

    async def select_removal(self) -> int:
        self.rows = await get_subscriptions(
            self.db, query=SubscriptionListQuery(), admin=self.account, load_admin_role=True
        )
        self.removed = [await self.serialize(user) for user in self.rows]
        return len(self.removed)

    async def remove(self) -> None:
        await remove_subscriptions(self.db, self.rows)

    async def sync_removed(self) -> None:
        if self.removed:
            await nudge_subscription_reconcile()

    def notify_removed(self) -> None:
        for user in self.removed:
            asyncio.create_task(notification.remove_subscription(user, self.actor))
        logger.info(
            f'Admin "{self.actor.username}" deleted {len(self.removed)} users belonging to admin "{self.account.username}"'
        )
