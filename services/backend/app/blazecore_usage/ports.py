"""Persistence boundary for one transactional BlazeCore accounting snapshot."""

from collections.abc import Mapping
from datetime import datetime
from typing import Any, Protocol
from uuid import UUID

from app.blazecore_usage.domain import SampleDecision, UsageSample


class UsageStore(Protocol):
    async def lock_report(self, subjects: tuple[UUID, ...]) -> bool:
        """Return whether the Node and generation are still active."""
        ...

    async def account_peers(self, now: datetime) -> None: ...

    async def lock_cursors(self) -> dict[UUID, Mapping[str, Any]]: ...

    async def eligible_profile(self, runtime_generation: str, now: datetime) -> tuple[int | None, dict[UUID, str]]: ...

    async def charge(self, subscription: UUID, amount: int, now: datetime) -> bool:
        """Return whether this charge crosses a quota."""
        ...

    async def record(self, sample: UsageSample, decision: SampleDecision, now: datetime) -> None: ...

    async def request_reconcile(self) -> None: ...

    async def commit(self) -> None: ...


class ScopedUsageStore(UsageStore, Protocol):
    async def verified_scopes(self, report, now: datetime) -> list: ...

    async def account_scopes(self, verified: list, now: datetime) -> None: ...
