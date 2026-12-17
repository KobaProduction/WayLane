"""Preserve the current SQL transaction and delegate all signed URL operations."""

from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Protocol
from uuid import UUID

from sqlalchemy.exc import IntegrityError

from app.db import AsyncSession
from app.db.crud.subscription import begin_subscription_status_write
from app.db.models import Subscription
from app.models.admin import AdminDetails
from app.subscription.adapters.legacy import set_alias
from app.subscription.application.link_edits import LinkCollision
from app.subscription.domain.link_edits import LinkVersion


class IssuedLink(Protocol):
    @property
    def url(self) -> str: ...


class SqlLinkEdits[Settings, Link: IssuedLink]:
    def __init__(
        self, db: AsyncSession, admin: AdminDetails, uuid: UUID, *,
        find: Callable[..., Awaitable[Subscription]], project: Callable[[Subscription], Awaitable[Settings]],
        issue: Callable[[Subscription], Awaitable[Link]],
        legacy_url: str | None = None, legacy_expires_at: datetime | None = None,
    ):
        self.db, self.admin, self.uuid = db, admin, uuid
        self.find, self.to_settings, self.issue_link = find, project, issue
        self.legacy_url, self.legacy_expires_at = legacy_url, legacy_expires_at
        self.row: Subscription | None = None

    def _row(self) -> Subscription:
        assert self.row is not None
        return self.row

    async def lock(self) -> None:
        await begin_subscription_status_write(self.db)
        self.row = await self.find(self.db, self.uuid, self.admin, action="update", lock=True)

    def version(self) -> LinkVersion:
        row = self._row()
        return LinkVersion(row.access_generation, row.public_uuid)

    async def update_alias(self, *, retain_previous: bool) -> None:
        row = self._row()
        alias = (await self.issue_link(row)).url if retain_previous else self.legacy_url
        set_alias(row, alias, self.legacy_expires_at, previous=retain_previous)

    def change_public_uuid(self, uuid: UUID) -> None:
        row = self._row()
        row.public_uuid = uuid
        row.access_generation += 1

    async def persist_settings(self) -> Settings:
        try:
            await self.db.flush()
            result = await self.to_settings(self._row())
            await self.db.commit()
        except IntegrityError:
            await self.db.rollback()
            raise LinkCollision from None
        return result

    def clear_alias_and_advance(self) -> None:
        row = self._row()
        row.clear_legacy_link()
        row.access_generation += 1

    async def commit_rotation(self) -> None:
        await self.db.commit()

    async def issue(self) -> Link:
        return await self.issue_link(self._row())
