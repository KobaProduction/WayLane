"""Authorize one complete UUID selection before dispatching its batch operation."""

from dataclasses import dataclass
from enum import StrEnum
from typing import Protocol
from uuid import UUID


class SubscriptionBatchAction(StrEnum):
    disable = "disable"
    enable = "enable"
    reset_usage = "reset_usage"
    delete = "delete"
    reissue = "reissue"


_PERMISSIONS = {
    SubscriptionBatchAction.disable: "update",
    SubscriptionBatchAction.enable: "update",
    SubscriptionBatchAction.reset_usage: "reset_usage",
    SubscriptionBatchAction.delete: "delete",
    SubscriptionBatchAction.reissue: "revoke_sub",
}
_POLICY_ACTIONS = {SubscriptionBatchAction.disable, SubscriptionBatchAction.enable, SubscriptionBatchAction.reset_usage}


class SelectionNotFound(Exception):
    """The complete selection cannot be processed under this authorization."""


@dataclass(frozen=True)
class VisibleAccount:
    uuid: UUID
    managed: bool
    owned_by_caller: bool


class PublicBatchPort(Protocol):
    def authorize(self, permission: str) -> None: ...
    async def visible(self, ids: set[UUID], permission: str) -> list[VisibleAccount]: ...
    async def authorize_core(self) -> bool:
        """Check the service identity and return whether its entitlement scope is unrestricted."""
        ...
    async def apply(self, action: SubscriptionBatchAction, ids: set[UUID], *, core_policy: bool) -> list[UUID]: ...


async def run_batch(port: PublicBatchPort, action: SubscriptionBatchAction, ids: set[UUID]) -> list[UUID]:
    permission = _PERMISSIONS[action]
    port.authorize(permission)
    rows = await port.visible(ids, permission)
    if {row.uuid for row in rows} != ids or len(rows) != len(ids):
        raise SelectionNotFound
    managed = [row for row in rows if row.managed]
    core_policy = bool(managed) and action in _POLICY_ACTIONS
    if core_policy and not await port.authorize_core() and any(not row.owned_by_caller for row in managed):
        raise SelectionNotFound
    changed = await port.apply(action, ids, core_policy=core_policy)
    return sorted(ids.intersection(changed), key=str)
