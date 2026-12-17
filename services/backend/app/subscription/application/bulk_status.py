"""Apply a scoped selection atomically, then synchronize and notify only actual transitions."""

from collections.abc import Callable, Sequence
from datetime import datetime
from typing import Protocol
from uuid import UUID

from app.subscription.domain.status_changes import AccountState, StatusChange, planned_status, require_policy_authority


class AccountStatusPort(Protocol):
    async def visible_for_update(self, ids: Sequence[UUID]) -> list[AccountState]: ...
    async def persist(self, changes: list[StatusChange], changed_at: datetime) -> None: ...
    async def synchronize(self, ids: list[UUID]) -> list[tuple[UUID, str]]: ...
    def notify(self, uuid: UUID, previous: str, current: str) -> None: ...


async def toggle_accounts(
    port: AccountStatusPort, ids: Sequence[UUID], *, disabled: bool, core_policy: bool, clock: Callable[[], datetime],
) -> list[UUID]:
    rows = await port.visible_for_update(ids)
    for row in rows:
        require_policy_authority(managed=row.managed, core_policy=core_policy)
    selected = [row for row in rows if (row.status == "disabled") != disabled]
    if not selected:
        return []

    changed_at = clock()
    changes = [change for row in selected if (change := planned_status(row, disabled=disabled, now=clock()))]
    await port.persist(changes, changed_at)
    if not changes:
        return []

    prior = {change.uuid: change.previous for change in changes}
    results = await port.synchronize(list(prior))
    for uuid, current in results:
        if uuid in prior and prior[uuid] != current:
            port.notify(uuid, prior[uuid], current)
    return [uuid for uuid, _ in results]

class StatusProjection(Protocol):
    @property
    def status(self) -> str: ...


class SingleAccountPort[View: StatusProjection](Protocol):
    def current(self) -> AccountState: ...
    async def persist(self, change: StatusChange, changed_at: datetime) -> None: ...
    async def synchronize(self) -> View: ...
    def notify(self, view: View, previous: str) -> None: ...


async def toggle_account[View: StatusProjection](
    port: SingleAccountPort[View], *, disabled: bool, clock: Callable[[], datetime],
) -> View:
    """The single endpoint returns a fresh synced view even for a no-op, unlike the batch endpoint."""
    row = port.current()
    require_policy_authority(managed=row.managed, core_policy=False)
    change = planned_status(row, disabled=disabled, now=clock())
    if change:
        await port.persist(change, clock())
    view = await port.synchronize()
    if view.status != row.status:
        port.notify(view, row.status)
    return view
