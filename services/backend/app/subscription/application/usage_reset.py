"""Scope a Core traffic reset and retain the current receipt/retry effects."""

from typing import Protocol
from uuid import UUID


class TrafficScopeHidden(Exception):
    pass


class ScopedUsageReset[View](Protocol):
    async def serialize_sqlite(self) -> None: ...
    async def scoped_owner(self, *, lock: bool) -> bool: ...
    def has_peer_scope(self) -> bool: ...
    async def apply(self, operation_uuid: UUID | None) -> None: ...
    async def refresh_projection(self) -> View: ...


async def reset_scoped_usage[View](port: ScopedUsageReset[View], operation_uuid: UUID | None) -> View:
    if operation_uuid is not None:
        await port.serialize_sqlite()
    owned = await port.scoped_owner(lock=operation_uuid is not None)
    if not owned and not port.has_peer_scope():
        raise TrafficScopeHidden
    await port.apply(operation_uuid)
    return await port.refresh_projection()


class UsageProjection(Protocol):
    @property
    def status(self) -> str: ...


class RecordedUsageReset[View: UsageProjection](Protocol):
    def require_authority(self, *, core_policy: bool) -> None: ...
    def status(self) -> str: ...
    async def store(self, operation_uuid: UUID | None) -> bool: ...
    async def reconcile(self) -> View: ...
    def notify(self, view: View, *, status_changed: bool) -> None: ...


async def reset_recorded_usage[View: UsageProjection](
    port: RecordedUsageReset[View], operation_uuid: UUID | None, *,
    core_policy: bool, emit_status_change: bool,
) -> View:
    port.require_authority(core_policy=core_policy)
    before = port.status()
    applied = await port.store(operation_uuid)
    # Retrying the same receipt reasserts the node state without erasing new bytes.
    view = await port.reconcile()
    if applied:
        port.notify(view, status_changed=emit_status_change and view.status != before)
    return view


class GlobalTrafficScopeRequired(Exception):
    pass


class GlobalUsageReset(Protocol):
    def can_reset_globally(self) -> bool: ...
    async def reset(self) -> None: ...
    async def reconcile(self) -> None: ...


async def reset_global_usage(port: GlobalUsageReset) -> None:
    if not port.can_reset_globally():
        raise GlobalTrafficScopeRequired
    await port.reset()
    await port.reconcile()
