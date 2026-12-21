"""Admit an identified device through the existing atomic registration port."""

from collections.abc import Callable
from datetime import datetime
from typing import Protocol

from app.subscription.domain.device_admission import (
    DeviceAdmissionDenied,
    DeviceRejection,
    KnownDevice,
    PresentedDevice,
    may_reuse_device,
)


class DeviceRegistry(Protocol):
    async def find(self, hwid: str) -> KnownDevice | None: ...
    async def register(self, hwid: str, presented: PresentedDevice, *, limit: int | None) -> bool: ...


async def admit_device(
    registry: DeviceRegistry, presented: PresentedDevice, *,
    limit: int | None, require_hwid: Callable[[], bool], clock: Callable[[], datetime],
    refresh_registration: bool = False,
) -> None:
    hwid = presented.hwid
    if not hwid:
        if require_hwid():
            raise DeviceAdmissionDenied(DeviceRejection.identity_required)
        return
    if not refresh_registration:
        existing = await registry.find(hwid)
        if existing and may_reuse_device(existing, presented, clock):
            return
    if not await registry.register(hwid, presented, limit=limit):
        raise DeviceAdmissionDenied(DeviceRejection.cap_reached)
