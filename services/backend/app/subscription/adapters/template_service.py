"""Bind subscription template use cases to SQL and the authorized caller boundary."""

from typing import Protocol

from app.db import AsyncSession
from app.db.crud.subscription_template import (
    get_subscription_templates,
    get_subscription_templates_simple,
)
from app.db.models import Admin, SubscriptionTemplate
from app.models.subscription_template import (
    BulkSubscriptionTemplatesActionResponse,
    BulkSubscriptionTemplateSelection,
    RemoveSubscriptionTemplatesResponse,
    SubscriptionTemplateCreate,
    SubscriptionTemplateListQuery,
    SubscriptionTemplateModify,
    SubscriptionTemplateResponse,
    SubscriptionTemplateSimple,
    SubscriptionTemplateSimpleListQuery,
    SubscriptionTemplatesSimpleResponse,
)
from app.operation.permissions import apply_template_access
from app.subscription.adapters.template_batch import SqlTemplateBatch
from app.subscription.adapters.template_lifecycle import SqlTemplateLifecycle
from app.subscription.application.template_lifecycle import create_template, delete_template, update_template
from app.subscription.application.templates import MissingTemplate, remove_selected, toggle_selected


class TemplateBoundary(Protocol):
    async def raise_error(self, message: str, code: int, db: AsyncSession | None = None): ...
    async def get_validated_subscription_template(self, db: AsyncSession, template_id: int) -> SubscriptionTemplate: ...
    async def validate_all_groups(self, db, model, admin, **kwargs): ...


class SubscriptionTemplateOperation:
    def __init__(self, boundary: TemplateBoundary):
        self.boundary = boundary

    async def _get_template_with_access(self, db: AsyncSession, template_id: int, admin: Admin) -> SubscriptionTemplate:
        """Fetch a user template, returning 404 if outside the admin's allowed set."""
        allowed = apply_template_access(admin, [template_id])
        if allowed is not None and template_id not in allowed:
            await self.boundary.raise_error("Subscription Template not found", 404)
        return await self.boundary.get_validated_subscription_template(db, template_id)

    def _template_lifecycle(
        self, db: AsyncSession, admin: Admin, *, template_id: int | None = None,
        new: SubscriptionTemplateCreate | None = None, patch: SubscriptionTemplateModify | None = None,
    ) -> SqlTemplateLifecycle:
        return SqlTemplateLifecycle(
            db, admin, access=self._get_template_with_access, groups=self.boundary.validate_all_groups,
            raise_error=self.boundary.raise_error, template_id=template_id, new=new, patch=patch,
        )

    async def create_subscription_template(
        self, db: AsyncSession, new_subscription_template: SubscriptionTemplateCreate, admin: Admin
    ) -> SubscriptionTemplateResponse:
        return await create_template(self._template_lifecycle(db, admin, new=new_subscription_template))

    async def modify_subscription_template(
        self, db: AsyncSession, template_id: int, modified_user_template: SubscriptionTemplateModify, admin: Admin
    ) -> SubscriptionTemplateResponse:
        return await update_template(
            self._template_lifecycle(db, admin, template_id=template_id, patch=modified_user_template)
        )

    async def remove_subscription_template(self, db: AsyncSession, template_id: int, admin: Admin) -> None:
        await delete_template(self._template_lifecycle(db, admin, template_id=template_id))

    async def get_subscription_templates(
        self, db: AsyncSession, query: SubscriptionTemplateListQuery, admin: Admin
    ) -> list[SubscriptionTemplateResponse]:
        query.ids = apply_template_access(admin, query.ids)
        return await get_subscription_templates(db, query)

    async def get_subscription_templates_simple(
        self, db: AsyncSession, query: SubscriptionTemplateSimpleListQuery, admin: Admin
    ) -> SubscriptionTemplatesSimpleResponse:
        """Get lightweight user template list with only id and name"""
        query.ids = apply_template_access(admin, query.ids)
        rows, total = await get_subscription_templates_simple(db=db, query=query)
        templates = [SubscriptionTemplateSimple(id=row[0], name=row[1]) for row in rows]
        return SubscriptionTemplatesSimpleResponse(templates=templates, total=total)

    async def bulk_remove_subscription_templates(
        self, db: AsyncSession, bulk_templates: BulkSubscriptionTemplateSelection, admin: Admin
    ) -> RemoveSubscriptionTemplatesResponse:
        """Remove multiple user templates by ID"""
        try:
            names = await remove_selected(SqlTemplateBatch(db, admin), list(bulk_templates.ids))
        except MissingTemplate:
            await self.boundary.raise_error("Subscription Template not found", 404)
        return RemoveSubscriptionTemplatesResponse(templates=names, count=len(names))

    async def bulk_set_subscription_templates_disabled(
        self,
        db: AsyncSession,
        bulk_templates: BulkSubscriptionTemplateSelection,
        admin: Admin,
        *,
        is_disabled: bool,
    ) -> BulkSubscriptionTemplatesActionResponse:
        try:
            names = await toggle_selected(SqlTemplateBatch(db, admin), list(bulk_templates.ids), disabled=is_disabled)
        except MissingTemplate:
            await self.boundary.raise_error("Subscription Template not found", 404)
        return BulkSubscriptionTemplatesActionResponse(templates=names, count=len(names))
