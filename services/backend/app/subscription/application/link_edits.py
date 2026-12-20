"""Order signed-link alias retention, identity rotation and persistence."""

from typing import Protocol
from uuid import UUID, uuid4

from app.subscription.domain.link_edits import LinkEdit, LinkVersion, should_change_uuid


class LinkCollision(Exception):
    pass


class LinkMutation[Settings](Protocol):
    async def lock(self) -> None: ...
    def version(self) -> LinkVersion: ...
    async def update_alias(self, *, retain_previous: bool) -> None: ...
    def change_public_uuid(self, uuid: UUID) -> None: ...
    async def persist_settings(self) -> Settings: ...


async def update_links[Settings](port: LinkMutation[Settings], draft: LinkEdit) -> Settings:
    await port.lock()
    changing = should_change_uuid(port.version(), draft)
    await port.update_alias(retain_previous=draft.retain_previous)
    if changing:
        port.change_public_uuid(uuid4())
    return await port.persist_settings()
