"""Authorize, validate, and persist a new account before its first publication."""

from typing import Protocol

from app.subscription.domain.device import DeviceBounds


class CreateAccountPort[View](Protocol):
    async def device_bounds(self) -> DeviceBounds: ...
    async def check_role_limits(self, device_limit: int | None) -> None: ...
    async def prepare(self) -> None: ...
    async def insert(self) -> None: ...
    async def publish(self) -> View: ...


async def create_account[View](port: CreateAccountPort[View]) -> View:
    devices = await port.device_bounds()
    await port.check_role_limits(devices.limit)
    devices.check()
    await port.prepare()
    await port.insert()
    return await port.publish()
