"""Bind the revision workflow to the existing scope, session, and dispatch."""

from collections.abc import Awaitable, Callable
from typing import Any
from uuid import UUID

from app.db import AsyncSession
from app.db.base import begin_immediate_if_sqlite
from app.db.models import Subscription, SubscriptionStatus
from app.db.subscription_reconcile import commit_with_reconcile_intent
from app.models.admin import AdminDetails
from app.models.subscription_models import SubscriptionModify
from app.operation.permissions import is_scope_all
from app.operator_context.adapters import OperatorType
from app.subscription.adapters.delivery_runtime import sync_subscription_access
from app.subscription.adapters.management import SubscriptionManagementOperation
from app.subscription.domain.policy import PolicySnapshot, PolicyUpdate


class SqlPolicy[View]:
    def __init__(
        self, db: AsyncSession, admin: AdminDetails, uuid: UUID, *,
        find: Callable[..., Awaitable[Subscription]], project: Callable[[Subscription], Awaitable[View]],
    ):
        self.db, self.admin, self.uuid = db, admin, uuid
        self.find, self.to_view = find, project
        self.row: Subscription | None = None

    def _row(self) -> Subscription:
        assert self.row is not None
        return self.row

    async def lock_and_read(self) -> PolicySnapshot:
        await begin_immediate_if_sqlite(self.db)
        self.row = row = await self.find(self.db, self.uuid, self.admin, action="update", lock=True)
        return PolicySnapshot(
            row.policy_revision, frozenset(row.group_ids), row.expire, row.data_limit, row.hwid_limit,
            row.status != SubscriptionStatus.disabled,
            is_scope_all(self.admin, "subscriptions", "set_entitlement") or row.admin_id == self.admin.id,
        )

    async def commit_revision(self, request: PolicyUpdate, enabled: bool | None) -> None:
        row = self._row()
        changes: dict[str, Any] = {}
        if "group_ids" in request.fields:
            changes["group_ids"] = list(request.group_ids or ())
        if "expire_at" in request.fields:
            changes["expire"] = request.expire_at or 0
        if "traffic_limit" in request.fields:
            changes["data_limit"] = request.traffic_limit or 0
        if "device_limit" in request.fields:
            changes["hwid_limit"] = request.device_limit
        if enabled is not None:
            changes["status"] = SubscriptionStatus.active if enabled else SubscriptionStatus.disabled
        row.policy_revision = request.revision
        if changes:
            await SubscriptionManagementOperation(operator_type=OperatorType.API).modify_subscription_by_uuid(
                self.db, subscription_uuid=row.uuid, modified_user=SubscriptionModify(**changes),
                admin=self.admin, core_policy=True,
            )
        else:
            await commit_with_reconcile_intent(self.db)

    async def refresh(self) -> None:
        await self.db.refresh(self._row())
        await self.db.refresh(self._row(), ["groups"])

    async def reconcile(self) -> None:
        if self.db.in_transaction():
            await self.db.commit()  # Release an exact replay's lock, or the post-commit refresh snapshot.
        await sync_subscription_access(self._row())

    async def project(self) -> View:
        return await self.to_view(self._row())
