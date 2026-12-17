"""Authorize, validate, and persist a new account before its first publication."""

from typing import Protocol

from app.subscription.domain.device import DeviceBounds


class CreateAccountPort[View](Protocol):
    async def require_manual_access(self) -> None: ...
    async def device_bounds(self) -> DeviceBounds: ...
    async def check_role_limits(self, device_limit: int | None) -> None: ...
    async def prepare(self) -> None: ...
    async def insert(self) -> None: ...
    async def publish(self) -> View: ...


async def create_account[View](port: CreateAccountPort[View], *, skip_role_limits: bool = False) -> View:
    if not skip_role_limits:
        await port.require_manual_access()
    devices = await port.device_bounds()
    if not skip_role_limits:
        await port.check_role_limits(devices.limit)
    devices.check()
    await port.prepare()
    await port.insert()
    return await port.publish()
