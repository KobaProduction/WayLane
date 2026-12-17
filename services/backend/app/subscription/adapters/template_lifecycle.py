"""Reuse existing scoped template lookup, group validation and SQL CRUD."""

import asyncio
from collections.abc import Awaitable, Callable

from sqlalchemy.exc import IntegrityError

from app.db import AsyncSession
from app.db.crud.subscription_template import (
    create_subscription_template,
    modify_subscription_template,
    remove_subscription_template,
)
from app.db.models import Admin, SubscriptionTemplate
from app.models.subscription_template import (
    SubscriptionTemplateCreate,
    SubscriptionTemplateModify,
    SubscriptionTemplateResponse,
)
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger

logger = get_logger("user-template-operation")


class SqlTemplateLifecycle:
    def __init__(
        self, db: AsyncSession, admin: Admin, *,
        access: Callable[..., Awaitable[SubscriptionTemplate]],
        groups: Callable[..., Awaitable[object]],
        raise_error: Callable[..., Awaitable[object]],
        template_id: int | None = None,
        new: SubscriptionTemplateCreate | None = None,
        patch: SubscriptionTemplateModify | None = None,
    ):
        self.db, self.admin, self.template_id = db, admin, template_id
        self.access, self.groups, self.raise_error = access, groups, raise_error
        self.new, self.patch = new, patch

    async def lookup(self) -> SubscriptionTemplate:
        assert self.template_id is not None
        return await self.access(self.db, self.template_id, self.admin)

    async def validate_new_groups(self) -> None:
        assert self.new is not None
        await self.groups(self.db, self.new, self.admin)

    async def create(self) -> SubscriptionTemplate:
        assert self.new is not None
        try:
            return await create_subscription_template(self.db, self.new)
        except IntegrityError:
            await self.raise_error("Template by this name already exists", 409, db=self.db)

    def created(self, row: SubscriptionTemplate) -> None:
        public = SubscriptionTemplateResponse.model_validate(row)
        asyncio.create_task(notification.create_subscription_template(public, self.admin.username))
        logger.info(f'Subscription template "{row.name}" created by admin "{self.admin.username}"')

    def edits_groups(self) -> bool:
        assert self.patch is not None
        return self.patch.group_ids is not None

    async def validate_changed_groups(self, row: SubscriptionTemplate) -> None:
        await self.groups(self.db, self.patch, self.admin, existing_group_ids=set(row.group_ids or []))

    async def update(self, row: SubscriptionTemplate) -> SubscriptionTemplate:
        assert self.patch is not None
        try:
            return await modify_subscription_template(self.db, row, self.patch)
        except IntegrityError:
            await self.raise_error("Template by this name already exists", 409, db=self.db)

    def updated(self, row: SubscriptionTemplate) -> None:
        public = SubscriptionTemplateResponse.model_validate(row)
        asyncio.create_task(notification.modify_subscription_template(public, self.admin.username))
        logger.info(f'Subscription template "{row.name}" modified by admin "{self.admin.username}"')

    async def delete(self, row: SubscriptionTemplate) -> None:
        await remove_subscription_template(self.db, row)

    def removed(self, row: SubscriptionTemplate) -> None:
        logger.info(f'Subscription template "{row.name}" deleted by admin "{self.admin.username}"')
        asyncio.create_task(notification.remove_subscription_template(row.name, self.admin.username))
