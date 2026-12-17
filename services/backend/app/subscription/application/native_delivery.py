"""Sequence delivery after authentication, without depending on SQL, HTTP, or templates."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

from app.subscription.domain.delivery_headers import inject_body_placement


@dataclass(frozen=True)
class NativePayload:
    body: str | bytes
    media_type: str
    headers: dict[str, str]


class NativeDelivery(Protocol):
    async def admit(self) -> None: ...
    async def record(self) -> None: ...
    async def render(self) -> tuple[str | bytes, str]: ...
    async def headers(self) -> tuple[dict[str, str], list[str]]: ...


async def deliver_native(port: NativeDelivery, *, placement: Callable[[], tuple[str, bool]]) -> NativePayload:
    await port.admit()
    await port.record()
    body, media_type = await port.render()
    headers, comments = await port.headers()
    if comments:
        position, encoded = placement()
        body = inject_body_placement(body, comments, position, encoded)
    return NativePayload(body, media_type, headers)
