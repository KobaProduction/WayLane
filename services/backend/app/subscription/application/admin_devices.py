"""Enforce all device-owner scopes before any read or mutation."""

from collections.abc import Sequence
from typing import Protocol
from uuid import UUID


class DeviceOwnerHidden(Exception):
    pass


class UnknownDevice(Exception):
    pass


class ScopedDeviceOwner[Account](Protocol):
    def require_subscription_read(self) -> None: ...
    async def lookup(self, scope_action: str) -> Account: ...


async def resolve_device_owner[Account](port: ScopedDeviceOwner[Account], actions: Sequence[str]) -> Account | None:
    port.require_subscription_read()
    account = None
    for action in actions:
        account = await port.lookup(action)
    return account


class AdminDeviceStore(Protocol):
    async def delete(self, uuid: UUID, hwid: str) -> bool: ...
    async def reset(self, uuid: UUID) -> int: ...


async def delete_admin_device(port: AdminDeviceStore, uuid: UUID, hwid: str) -> None:
    if not await port.delete(uuid, hwid):
        raise UnknownDevice
