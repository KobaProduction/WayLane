"""Use short-lived public evidence and revalidate a selection before handing it to install."""

from asyncio import Lock
from datetime import UTC, datetime, timedelta

from .domain import Artifact, Snapshot, select_artifact
from .ports import OfficialReleaseSource, OfficialSourceUnavailable


class Catalog:
    def __init__(self, source: OfficialReleaseSource) -> None:
        self.source = source
        self.snapshot: Snapshot | None = None
        self.refresh = Lock()

    async def read(self, *, refresh: bool = False) -> Snapshot:
        async with self.refresh:
            if not refresh and self._fresh():
                return self.snapshot
            self.snapshot = await self._discover()
            return self.snapshot

    def _fresh(self) -> bool:
        snapshot = self.snapshot
        if snapshot is None:
            return False
        # Browsing resolves multiple Git tags per page. Installs always revalidate independently.
        ttl = timedelta(seconds=20) if snapshot.status == "unavailable" else timedelta(minutes=15)
        return datetime.now(UTC) - snapshot.observed_at < ttl

    async def _discover(self) -> Snapshot:
        try:
            entries = await self.source.entries()
        except OfficialSourceUnavailable:
            return Snapshot(datetime.now(UTC), "unavailable", ())
        state = "ready" if all(item.status == "preparable" for item in entries) else "partial"
        return Snapshot(datetime.now(UTC), state, entries)

    async def resolve(self, release_id: str, revision: str) -> Artifact:
        return select_artifact(await self.read(refresh=True), release_id, revision)
