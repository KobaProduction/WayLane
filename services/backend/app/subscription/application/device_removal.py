"""Keep device removal and its outbox record atomic before dispatch."""

from typing import Literal, Protocol


class DeviceRemovalPort(Protocol):
    async def delete_one(self, hwid: str) -> int: ...
    async def delete_all(self) -> int: ...
    async def enqueue(
        self, event: Literal["device.removed", "device.reset"], hwid: str | None,
        details: dict[str, int] | None = None,
    ) -> str | None: ...
    async def commit(self) -> None: ...
    def dispatch(self, event_id: str) -> None: ...


async def remove_device(port: DeviceRemovalPort, hwid: str) -> bool:
    count = await port.delete_one(hwid)
    pending = await port.enqueue("device.removed", hwid) if count > 0 else None
    await port.commit()
    if pending:
        port.dispatch(pending)
    return count > 0


async def reset_devices(port: DeviceRemovalPort) -> int:
    count = await port.delete_all()
    pending = await port.enqueue("device.reset", None, {"removed_count": count}) if count > 0 else None
    await port.commit()
    if pending:
        port.dispatch(pending)
    return count
