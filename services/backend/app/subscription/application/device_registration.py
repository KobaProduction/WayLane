"""Serialize known-device refresh and first admission before committing their outbox events."""

from typing import Protocol

from app.subscription.domain.device_admission import KnownDevice, PresentedDevice


class DeviceRegistration(Protocol):
    async def begin(self, *, limited: bool) -> None: ...
    async def lock_device(self, hwid: str) -> KnownDevice | None: ...
    async def count(self) -> int: ...
    async def record_limit(self, limit: int) -> str | None: ...
    async def register(self, hwid: str, presented: PresentedDevice, existing: KnownDevice | None) -> str | None: ...
    async def commit(self) -> None: ...
    def dispatch(self, event_id: str) -> None: ...


async def register_device(
    port: DeviceRegistration, hwid: str, presented: PresentedDevice, *, limit: int | None,
) -> bool:
    limited = limit is not None and limit > 0
    await port.begin(limited=limited)
    existing = await port.lock_device(hwid)
    blocked = limited and existing is None and await port.count() >= limit
    if blocked:
        event = await port.record_limit(limit)
    else:
        event = await port.register(hwid, presented, existing)
    await port.commit()
    if event:
        port.dispatch(event)
    return not blocked
