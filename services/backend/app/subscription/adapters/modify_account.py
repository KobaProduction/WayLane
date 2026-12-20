"""Bind single-subscription updates to the existing session and outbound effects."""

import asyncio
from collections.abc import Awaitable, Callable

from app.db import AsyncSession
from app.db.crud.subscription import refresh_and_load_subscription
from app.db.models import Group, Subscription
from app.db.subscription_reconcile import commit_with_reconcile_intent
from app.models.admin import AdminDetails
from app.models.subscription_models import SubscriptionModify, SubscriptionNotificationResponse
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger
from app.subscription.adapters.delivery_runtime import nudge_subscription_reconcile
from app.subscription.adapters.write_policy import (
    SqlSubscriptionWritePolicy,
    apply_explicit_null_hwid_limit,
    require_core_policy_context,
)
from app.subscription.application.modify_account import NodeSignature

logger = get_logger("subscription-operation")


class SqlModifyAccount:
    def __init__(
        self, db: AsyncSession, row: Subscription, draft: SubscriptionModify, admin: AdminDetails,
        policy: SqlSubscriptionWritePolicy, *, project: Callable[[Subscription], Awaitable[SubscriptionNotificationResponse]],
        write: Callable[..., Awaitable[Subscription]],
        signature: Callable[[Subscription], Awaitable[NodeSignature]], groups: list[Group] | None = None,
    ):
        self.db, self.row, self.draft, self.admin = db, row, draft, admin
        self.policy, self.project_row = policy, project
        self.store, self.sign, self.groups = write, signature, groups

    def require_authority(self, *, core_policy: bool) -> None:
        require_core_policy_context(self.row, core_policy=core_policy)

    async def signature(self) -> NodeSignature:
        return await self.sign(self.row)

    async def prepare(self) -> None:
        self.groups = await self.policy.prepare(
            self.db, self.row, self.draft, self.admin,
        )

    def status(self) -> str:
        return self.row.status

    async def write(self) -> None:
        apply_explicit_null_hwid_limit(self.row, self.draft)
        try:
            self.row = await self.store(self.db, self.row, self.draft, groups=self.groups, commit=False)
        except ValueError as exc:
            await self.policy.fail(message=str(exc), code=400, db=self.db)

    async def commit(self, *, redistribute: bool, core_policy: bool) -> None:
        if redistribute or core_policy:
            await commit_with_reconcile_intent(self.db)
        else:
            await self.db.commit()
        await refresh_and_load_subscription(self.db, self.row)

    async def project(self, *, redistribute: bool) -> SubscriptionNotificationResponse:
        if redistribute:
            await nudge_subscription_reconcile()
        return await self.project_row(self.row)

    def notify(self, view: SubscriptionNotificationResponse, *, old_status: str) -> None:
        logger.info(f'Subscription "{view.uuid}" with id "{self.row.uuid}" modified by admin "{self.admin.username}"')
        asyncio.create_task(notification.modify_subscription(view, self.admin))
        if view.status != old_status:
            asyncio.create_task(notification.subscription_status_change(view, self.admin))
            old = getattr(old_status, "value", old_status)
            new = getattr(view.status, "value", view.status)
            logger.info(f'Subscription "{self.row.uuid}" status changed from "{old}" to "{new}"')
