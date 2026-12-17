"""Connect native delivery to the existing accounting buffer and renderer hooks."""

from collections.abc import Awaitable, Callable
from uuid import UUID

from app.db import AsyncSession
from app.db.crud.subscription import subscription_update
from app.request_observability.adapters import phase


class SqlNativeDelivery:
    def __init__(
        self, db: AsyncSession, uuid: UUID, user_agent: str, *, ip: str | None, hwid: str | None,
        admit: Callable[[], Awaitable[None]],
        render: Callable[[], Awaitable[tuple[str | bytes, str]]],
        headers: Callable[[], Awaitable[tuple[dict[str, str], list[str]]]],
    ):
        self.db, self.uuid, self.user_agent, self.ip, self.hwid = db, uuid, user_agent, ip, hwid
        self._admit, self._render, self._headers = admit, render, headers

    async def admit(self) -> None:
        await self._admit()

    async def record(self) -> None:
        await subscription_update(self.db, self.uuid, self.user_agent, ip=self.ip, hwid=self.hwid)

    async def render(self) -> tuple[str | bytes, str]:
        with phase("subscription.render"):
            return await self._render()

    async def headers(self) -> tuple[dict[str, str], list[str]]:
        return await self._headers()
