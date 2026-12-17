"""Bind the entitlement transaction to its existing scoped lookup and dispatch."""

from collections.abc import Awaitable, Callable
from uuid import UUID

from app.db import AsyncSession
from app.db.base import begin_immediate_if_sqlite
from app.db.models import Subscription
from app.db.subscription_reconcile import commit_with_reconcile_intent
from app.models.admin import AdminDetails
from app.subscription.adapters.delivery_runtime import sync_subscription_access
from app.subscription.domain.entitlement import EntitlementRevision


class SqlEntitlement[View]:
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

    async def lock_and_read(self) -> EntitlementRevision:
        await begin_immediate_if_sqlite(self.db)
        self.row = row = await self.find(self.db, self.uuid, self.admin, action="set_entitlement", lock=True)
        return EntitlementRevision(row.entitlement_revision, row.entitlement)

    async def commit(self, requested: EntitlementRevision) -> None:
        row = self._row()
        row.entitlement_revision = requested.revision
        row.entitlement = requested.state
        await commit_with_reconcile_intent(self.db)

    async def reassert(self) -> None:
        if self.db.in_transaction():
            # A replay only locked the current entitlement row; release it before the worker.
            await self.db.commit()
        await sync_subscription_access(self._row())

    async def project(self) -> View:
        return await self.to_view(self._row())
