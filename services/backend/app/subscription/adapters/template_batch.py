"""Persistence, admin scoping and post-commit notifications for bulk template operations."""

import asyncio

from app.db import AsyncSession
from app.db.crud.subscription_template import (
    get_subscription_templates,
    load_subscription_template_attrs,
    remove_subscription_templates,
)
from app.db.models import Admin, SubscriptionTemplate
from app.models.subscription_template import SubscriptionTemplateListQuery, SubscriptionTemplateResponse
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger
from app.operation.permissions import apply_template_access
from app.subscription.application.templates import TemplateState

logger = get_logger("user-template-operation")


class SqlTemplateBatch:
    def __init__(self, db: AsyncSession, admin: Admin):
        self.db = db
        self.admin = admin
        self.rows: dict[int, SubscriptionTemplate] = {}

    async def find_allowed(self, requested: list[int]) -> list[TemplateState]:
        allowed = apply_template_access(self.admin, requested)
        rows = await get_subscription_templates(self.db, SubscriptionTemplateListQuery(ids=allowed or []))
        self.rows = {row.id: row for row in rows}
        return [TemplateState(row.id, row.name, row.is_disabled) for row in rows]

    async def delete(self, templates: list[TemplateState]) -> None:
        await remove_subscription_templates(self.db, [row.id for row in templates])
        for item in templates:
            logger.info(f'Subscription template "{item.name}" deleted by admin "{self.admin.username}"')
            asyncio.create_task(notification.remove_subscription_template(item.name, self.admin.username))

    async def set_disabled(self, templates: list[TemplateState], *, disabled: bool) -> None:
        changed = [self.rows[template.id] for template in templates]
        for row in changed:
            row.is_disabled = disabled
        await self.db.commit()
        for row in changed:
            await self.db.refresh(row)
            await load_subscription_template_attrs(row)
            event = SubscriptionTemplateResponse.model_validate(row)
            asyncio.create_task(notification.modify_subscription_template(event, self.admin.username))
            logger.info(
                f'Subscription template "{row.name}" bulk {"disabled" if disabled else "enabled"} '
                f'by admin "{self.admin.username}"'
            )
