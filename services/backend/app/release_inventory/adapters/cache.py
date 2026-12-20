"""Cache portable release listings only. Installation and node readiness use live adapters."""

import asyncio
import json
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from time import monotonic

from pydantic import TypeAdapter
from valkey.asyncio import Valkey
from valkey.exceptions import ValkeyError

from app.blazecore_release_catalog.domain import Snapshot as Blaze
from app.xray_release_catalog.domain import Snapshot as Xray

LISTING_TTL = timedelta(hours=1)
_RETAIN = timedelta(days=7)
_RETRY = 300
_CACHE_ERRORS = (ValkeyError, OSError, TimeoutError)


def _timestamps(record: dict) -> dict:
    # Preserve the stdlib datetime representation used in Xray revision comparisons.
    for field in ("observed_at", "published_at", "discovered_at"):
        if record.get(field) is not None:
            value = datetime.fromisoformat(record[field])
            if value.tzinfo is None:
                raise ValueError("Expected an aware release timestamp")
            record[field] = value
    return record


def _usable(snapshot: Blaze | Xray | None) -> bool:
    return snapshot is not None and timedelta() <= datetime.now(UTC) - snapshot.observed_at < _RETAIN


def _available(snapshot: Blaze | Xray) -> bool:
    return any(item.status in {"selectable", "preparable"} for item in snapshot.entries)


class Inventory[T: (Blaze, Xray)]:
    lease_seconds = _RETRY

    def __init__(self, scope: str, model: type[T], discover: Callable[[], Awaitable[T]]):
        self.key = "waylane:releases:v1:" + scope
        self.model = model
        self.codec = TypeAdapter(model)
        self.discover = discover
        self.snapshot: T | None = None
        self.lock = asyncio.Lock()
        self.next_attempt = 0.0
        self.prepared: tuple[float, str, str, T] | None = None

    async def evidence(self, verify: Callable[[], Awaitable[T]], preparing: bool, revision: str, release_id: str) -> T:
        # A stop and its subsequent deploy may span two requests. Reuse only
        # recently checked local evidence, never the serialized browsing data.
        if not preparing and self.prepared:
            expires, checked_revision, checked_id, snapshot = self.prepared
            if monotonic() < expires and (checked_revision, checked_id) == (revision, release_id):
                return snapshot
        current = await verify()
        if preparing and current.status != "unavailable":
            self.prepared = (monotonic() + 120, revision, release_id, current)
        return current

    async def reconcile(self, cache: Valkey | None, current: T) -> None:
        if not current.entries or current.status == "unavailable":
            return
        async with self.lock:
            if self.snapshot and current.observed_at <= self.snapshot.observed_at:
                return
            await self._publish(cache, current)

    async def read(self, cache: Valkey | None) -> T:
        if _usable(self.snapshot):
            return self.snapshot
        await self.refresh(cache)
        if _usable(self.snapshot):
            return self.snapshot
        return self.model(datetime.now(UTC), "unavailable", ())

    def _due(self) -> bool:
        if monotonic() < self.next_attempt:
            return False
        return self.snapshot is None or datetime.now(UTC) >= self._refresh_at(self.snapshot)

    def _refresh_at(self, snapshot: T) -> datetime:
        return snapshot.observed_at + LISTING_TTL

    async def _restore(self, cache: Valkey) -> None:
        raw = await cache.get(self.key)
        if not raw:
            return
        try:
            candidate = self.codec.validate_python(json.loads(raw, object_hook=_timestamps), strict=False)
        except (ValueError, TypeError, RecursionError):
            return
        if _usable(candidate) and (not self.snapshot or candidate.observed_at > self.snapshot.observed_at):
            self.snapshot = candidate

    async def _claim(self, cache: Valkey | None) -> bool:
        if cache is None:
            return True
        try:
            await self._restore(cache)
            if not self._due():
                return False
            if await cache.set(self.key + ":refresh", "1", nx=True, ex=self.lease_seconds):
                return True
            # A different process owns this refresh. On cold start wait for its result.
            if not self.snapshot:
                await self._wait_for_owner(cache)
            return False
        except _CACHE_ERRORS:
            return True

    async def _wait_for_owner(self, cache: Valkey) -> None:
        for _ in range(24):
            if await cache.exists(self.key + ":failed"):
                break
            await asyncio.sleep(0.5)
            await self._restore(cache)
            if self.snapshot:
                break
        self.next_attempt = monotonic() + 15

    async def _save(self, cache: Valkey | None, result: T | None) -> None:
        if cache is None:
            return
        try:
            if result is None:
                await cache.set(self.key + ":failed", "1", ex=_RETRY)
            else:
                await cache.set(self.key, self.codec.dump_json(result), ex=int(_RETAIN.total_seconds()))
        except _CACHE_ERRORS:
            return

    async def _publish(self, cache: Valkey | None, result: T) -> None:
        self.snapshot = result
        self.next_attempt = 0.0
        await self._save(cache, result)

    async def refresh(self, cache: Valkey | None) -> None:
        async with self.lock:
            if not self._due() or not await self._claim(cache):
                return
            self.next_attempt = monotonic() + _RETRY
            result = await self.discover()
            failed = result.status == "unavailable" or not result.entries
            if failed or self._keep_previous(result):
                await self._save(cache, None)
                return
            await self._publish(cache, result)

    def _keep_previous(self, result: T) -> bool:
        return self.snapshot is not None and _available(self.snapshot) and not _available(result)
