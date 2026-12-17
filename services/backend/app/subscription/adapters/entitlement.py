"""Bind the entitlement transaction to its existing scoped lookup and dispatch."""

from collections.abc import Awaitable, Callable
from uuid import UUID

from app.db import AsyncSession
from app.db.models import Subscription
from app.models.admin import AdminDetails
from app.subscription.domain.entitlement import EntitlementRevision
from app.subscription_delivery import sync_subscription_access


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
        self.row = row = await self.find(self.db, self.uuid, self.admin, action="set_entitlement", lock=True)
        return EntitlementRevision(row.entitlement_revision, row.entitlement)

    async def commit(self, requested: EntitlementRevision) -> None:
        row = self._row()
        row.entitlement_revision = requested.revision
        row.entitlement = requested.state
        await self.db.commit()

    async def reassert(self) -> None:
        await sync_subscription_access(self._row())

    async def project(self) -> View:
        return await self.to_view(self._row())
