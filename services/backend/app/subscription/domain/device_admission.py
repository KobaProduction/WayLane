"""Existing device refresh rules, independent of subscription transport and storage."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from typing import Protocol


@dataclass(frozen=True)
class PresentedDevice:
    hwid: str | None
    os: str | None
    version: str | None
    model: str | None


class KnownDevice(Protocol):
    @property
    def last_used_at(self) -> datetime | None: ...
    @property
    def device_os(self) -> str | None: ...
    @property
    def os_version(self) -> str | None: ...
    @property
    def device_model(self) -> str | None: ...


class DeviceRejection(StrEnum):
    identity_required = "hwid_required"
    cap_reached = "device_limit"


class DeviceAdmissionDenied(Exception):
    def __init__(self, reason: DeviceRejection):
        self.reason = reason
        super().__init__(reason.value)


def may_reuse_device(existing: KnownDevice, presented: PresentedDevice, clock: Callable[[], datetime]) -> bool:
    last_used = existing.last_used_at
    if last_used is not None and last_used.tzinfo is None:
        last_used = last_used.replace(tzinfo=UTC)
    if last_used is None or (clock() - last_used).total_seconds() >= 300:
        return False

    # Metadata refreshes still reach the outbox even inside the last-used debounce.
    incoming = (presented.os, presented.version, presented.model)
    stored = (existing.device_os, existing.os_version, existing.device_model)
    return all(value is None or value == previous for value, previous in zip(incoming, stored, strict=True))
