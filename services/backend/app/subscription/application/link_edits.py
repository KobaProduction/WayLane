"""Order signed-link alias retention, identity rotation and persistence."""

from typing import Protocol
from uuid import UUID

from app.subscription.domain.link_edits import LinkEdit, LinkVersion, should_change_uuid


class LinkCollision(Exception):
    pass


class LinkMutation[Settings, Link](Protocol):
    async def lock(self) -> None: ...
    def version(self) -> LinkVersion: ...
    async def update_alias(self, *, retain_previous: bool) -> None: ...
    def change_public_uuid(self, uuid: UUID) -> None: ...
    async def persist_settings(self) -> Settings: ...
    def clear_alias_and_advance(self) -> None: ...
    async def commit_rotation(self) -> None: ...
    async def issue(self) -> Link: ...


async def update_links[Settings, Link](port: LinkMutation[Settings, Link], draft: LinkEdit) -> Settings:
    await port.lock()
    changing = should_change_uuid(port.version(), draft)
    await port.update_alias(retain_previous=draft.retain_previous)
    if changing:
        port.change_public_uuid(draft.version.public_uuid)
    return await port.persist_settings()


async def rotate_link[Settings, Link](port: LinkMutation[Settings, Link]) -> Link:
    await port.lock()
    port.clear_alias_and_advance()
    await port.commit_rotation()
    return await port.issue()
