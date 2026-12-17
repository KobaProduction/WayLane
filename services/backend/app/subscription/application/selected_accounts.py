"""Batch workflows on a completely authorized selection of UUID-identified accounts."""

from dataclasses import dataclass
from typing import Literal, Protocol
from uuid import UUID

from app.subscription.domain.status_changes import require_policy_authority


@dataclass(frozen=True)
class AccountView:
    uuid: UUID
    status: str


@dataclass(frozen=True)
class AccountRef(AccountView):
    managed: bool


class SelectedAccountsPort(Protocol):
    async def select(self, ids: list[UUID], action: str) -> list[AccountRef]: ...
    async def snapshot_before_delete(self) -> None: ...
    async def delete(self) -> None: ...
    async def removed(self, uuid: UUID) -> None: ...
    async def reset_usage(self) -> None: ...
    async def rotate_access(self) -> None: ...
    async def sync_and_project(self) -> list[AccountView]: ...
    def notify(self, uuid: UUID, kind: Literal["status", "reset", "revoked"]) -> None: ...


async def remove_accounts(port: SelectedAccountsPort, ids: list[UUID]) -> list[UUID]:
    rows = await port.select(ids, "delete")
    await port.snapshot_before_delete()
    await port.delete()
    for row in rows:
        await port.removed(row.uuid)
    return [row.uuid for row in rows]


async def reset_accounts(port: SelectedAccountsPort, ids: list[UUID], *, core_policy: bool) -> list[UUID]:
    rows = await port.select(ids, "reset_usage")
    for row in rows:
        require_policy_authority(managed=row.managed, core_policy=core_policy)
    before = {row.uuid: row.status for row in rows}
    await port.reset_usage()
    updated = await port.sync_and_project()
    for row in updated:
        if row.status != before[row.uuid]:
            port.notify(row.uuid, "status")
        port.notify(row.uuid, "reset")
    return [row.uuid for row in updated]


async def rotate_accounts(port: SelectedAccountsPort, ids: list[UUID]) -> list[UUID]:
    await port.select(ids, "revoke_sub")
    await port.rotate_access()
    updated = await port.sync_and_project()
    for row in updated:
        port.notify(row.uuid, "revoked")
    return [row.uuid for row in updated]
