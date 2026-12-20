"""Read/save access settings; external effects occur only after a material commit."""

from collections.abc import Awaitable, Callable
from typing import Protocol

from app.subscription.domain.access import (
    AccessSnapshot,
    check_response_headers,
)


class AccessStore(Protocol):
    async def read(self) -> AccessSnapshot: ...

    async def write(self, submitted: AccessSnapshot) -> tuple[AccessSnapshot, bool]: ...


class AccessService:
    def __init__(
        self, store: AccessStore, refresh: Callable[[], Awaitable[None]],
    ):
        self.store = store
        self.refresh = refresh

    async def read(self) -> AccessSnapshot:
        return await self.store.read()

    async def save(self, submitted: AccessSnapshot) -> AccessSnapshot:
        check_response_headers(submitted.config)
        saved, changed = await self.store.write(submitted)
        if changed:
            await self.refresh()
        return saved
