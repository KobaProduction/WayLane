"""HTTP permission checks, SQL selection and existing account operation dispatch."""

from collections.abc import Awaitable, Callable
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import Select

from app.db import AsyncSession
from app.db.crud.subscription import begin_subscription_status_write
from app.db.models import Subscription
from app.models.admin import AdminDetails
from app.models.subscription_models import BulkSubscriptionsSelection
from app.operation.permissions import PermissionDenied, enforce_permission, is_scope_all
from app.operator_context.adapters import OperatorType
from app.subscription.adapters.management import SubscriptionManagementOperation
from app.subscription.application.public_batch import SubscriptionBatchAction, VisibleAccount
from app.subscription.domain.entitlement import is_core_managed


class SqlPublicBatch:
    def __init__(
        self, db: AsyncSession, admin: AdminDetails, *, scoped: Callable[..., Select],
        require_core: Callable[[AdminDetails], Awaitable[AdminDetails]],
    ):
        self.db, self.admin = db, admin
        self.scoped, self.require_core = scoped, require_core

    def authorize(self, permission: str) -> None:
        try:
            enforce_permission(self.admin, "subscriptions", permission)
        except PermissionDenied as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc

    async def visible(self, ids: set[UUID], permission: str) -> list[VisibleAccount]:
        query = self.scoped(self.admin, action=permission).where(Subscription.uuid.in_(ids))
        if permission in {"update", "reset_usage"}:
            # Authorization depends on mutable ownership and Core facts, so
            # retain the same locks through the selected accounts' mutation.
            if (
                permission == "reset_usage"
                and self.db.get_bind().dialect.name in {"mysql", "mariadb"}
                and self.db.in_transaction()
            ):
                await self.db.rollback()
            await begin_subscription_status_write(self.db)
            query = query.order_by(Subscription.uuid).with_for_update(of=Subscription)
            query = query.execution_options(populate_existing=True)
        rows = (await self.db.execute(query)).scalars().all()
        return [VisibleAccount(r.uuid, is_core_managed(r), r.admin_id == self.admin.id) for r in rows]

    async def authorize_core(self) -> bool:
        await self.require_core(self.admin)
        return is_scope_all(self.admin, "subscriptions", "set_entitlement")

    async def apply(self, action: SubscriptionBatchAction, ids: set[UUID], *, core_policy: bool) -> list[UUID]:
        operation = SubscriptionManagementOperation(operator_type=OperatorType.API)
        selected = BulkSubscriptionsSelection(uuids=ids)
        if action is SubscriptionBatchAction.disable:
            result = await operation.bulk_disable_subscriptions(self.db, selected, self.admin, core_policy=core_policy)
        elif action is SubscriptionBatchAction.enable:
            result = await operation.bulk_enable_subscriptions(self.db, selected, self.admin, core_policy=core_policy)
        elif action is SubscriptionBatchAction.reset_usage:
            result = await operation.bulk_reset_subscription_data_usage(self.db, selected, self.admin, core_policy=core_policy)
        elif action is SubscriptionBatchAction.reissue:
            result = await operation.bulk_revoke_subscription_sub(self.db, selected, self.admin)
        else:
            result = await operation.bulk_remove_subscriptions(self.db, selected, self.admin)
        return result.uuids
