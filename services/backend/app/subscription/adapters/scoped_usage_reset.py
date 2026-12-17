"""Use the current UUID lookup, Core-scoped reset and SQLite write serialization."""

from collections.abc import Awaitable, Callable
from uuid import UUID

from app.db import AsyncSession
from app.db.crud.subscription import begin_subscription_status_write
from app.db.models import Subscription
from app.models.admin import AdminDetails
from app.operation.permissions import is_scope_all
from app.operator_context.adapters import OperatorType
from app.subscription.adapters.delivery_runtime import reconcile_subscriptions
from app.subscription.adapters.management import SubscriptionManagementOperation


class SqlScopedUsageReset[View]:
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

    async def serialize_write(self) -> None:
        if self.db.get_bind().dialect.name in {"mysql", "mariadb"} and self.db.in_transaction():
            # Start the write-side snapshot after the authentication-only transaction.
            await self.db.rollback()
        await begin_subscription_status_write(self.db)

    async def scoped_owner(self, *, lock: bool) -> bool:
        self.row = row = await self.find(self.db, self.uuid, self.admin, action="reset_usage", lock=lock)
        return row.admin_id == self.admin.id

    def has_peer_scope(self) -> bool:
        return all(is_scope_all(self.admin, "subscriptions", action) for action in ("set_entitlement", "update"))

    async def apply(self, operation_uuid: UUID | None) -> None:
        operation = SubscriptionManagementOperation(operator_type=OperatorType.API)
        await operation.reset_subscription_data_usage_by_uuid(
            self.db, subscription_uuid=self._row().uuid, admin=self.admin, core_policy=True, operation_uuid=operation_uuid,
        )

    async def refresh_projection(self) -> View:
        row = self._row()
        await self.db.refresh(row)
        return await self.to_view(row)


class SqlGlobalUsageReset:
    def __init__(self, db: AsyncSession, admin: AdminDetails):
        self.db, self.admin = db, admin

    def can_reset_globally(self) -> bool:
        return all(is_scope_all(self.admin, "subscriptions", action)
                   for action in ("set_entitlement", "update", "reset_usage"))

    async def reset(self) -> None:
        operation = SubscriptionManagementOperation(operator_type=OperatorType.API)
        await operation.reset_subscriptions_data_usage(self.db, self.admin)

    async def reconcile(self) -> None:
        await reconcile_subscriptions()
