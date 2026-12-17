"""Commit one entitlement revision, or reassert an exact replay."""

from typing import Protocol

from app.subscription.domain.entitlement import EntitlementRevision, should_commit


class EntitlementPort[View](Protocol):
    async def lock_and_read(self) -> EntitlementRevision: ...
    async def commit(self, requested: EntitlementRevision) -> None: ...
    async def reassert(self) -> None: ...
    async def project(self) -> View: ...


async def update_entitlement[View](port: EntitlementPort[View], requested: EntitlementRevision) -> View:
    current = await port.lock_and_read()
    if should_commit(current, requested):
        await port.commit(requested)
    # A previous response may have failed after commit and before delivery.
    await port.reassert()
    return await port.project()
