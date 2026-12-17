"""Read/save access settings; external effects occur only after a material commit."""

from collections.abc import Awaitable, Callable
from typing import Protocol

from app.subscription.domain.access import (
    AccessSnapshot,
    InvalidAccessConfiguration,
    check_delivery_requirements,
    check_response_headers,
    webhook_targets,
)


class AccessStore(Protocol):
    async def read(self) -> AccessSnapshot: ...

    async def write(self, submitted: AccessSnapshot) -> tuple[AccessSnapshot, bool]: ...


class AccessService:
    def __init__(
        self, store: AccessStore, validate_url: Callable[[str, bool], None],
        signing_ready: Callable[[], bool], refresh: Callable[[], Awaitable[None]],
    ):
        self.store = store
        self.validate_url = validate_url
        self.signing_ready = signing_ready
        self.refresh = refresh

    async def read(self) -> AccessSnapshot:
        return await self.store.read()

    async def save(self, submitted: AccessSnapshot) -> AccessSnapshot:
        check_response_headers(submitted.config)
        targets = webhook_targets(submitted.config)
        for target in targets:
            if target.url:
                try:
                    self.validate_url(target.url, target.private)
                except ValueError as error:
                    raise InvalidAccessConfiguration(str(error)) from error
        check_delivery_requirements(targets, signing_ready=self.signing_ready())
        saved, changed = await self.store.write(submitted)
        if changed:
            await self.refresh()
        return saved
