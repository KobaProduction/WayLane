"""Retry failed stable proofs without refreshing unrelated releases or extending their lifetime."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta

from valkey.asyncio import Valkey

from app.blazecore_release_catalog.application import Catalog
from app.blazecore_release_catalog.domain import Entry, Snapshot

from .cache import LISTING_TTL, Inventory

_RETRY_MINUTES = (1, 2, 5, 15)


def _discovery_due(snapshot: Snapshot) -> datetime:
    return (snapshot.discovered_at or snapshot.observed_at) + LISTING_TTL


def _listing_entry(row: Entry, previous: Entry | None, retry: bool) -> Entry:
    # Only a transient verifier outage may reuse an identical, previously confirmed listing.
    # Never carry a pending proof across another full discovery.
    if not row.pending_digest or not previous or previous.release != row.release:
        return row
    if previous.pending_digest and not retry:
        return row
    if previous.status == "selectable" and previous.digest == row.pending_digest:
        return replace(previous, pending_digest=row.pending_digest)
    return row


class BlazeInventory(Inventory[Snapshot]):
    lease_seconds = 60

    def __init__(self, scope: str, catalog: Catalog):
        self.catalog = catalog
        super().__init__(scope, Snapshot, self._discover)

    def _refresh_at(self, snapshot: Snapshot) -> datetime:
        full = _discovery_due(snapshot)
        if not any(row.needs_attestation for row in snapshot.entries):
            return full
        delay = _RETRY_MINUTES[min(snapshot.retry_count, len(_RETRY_MINUTES) - 1)]
        return min(full, snapshot.observed_at + timedelta(minutes=delay))

    def _retrying(self) -> bool:
        return self.snapshot is not None and datetime.now(UTC) < _discovery_due(self.snapshot)

    async def _discover(self) -> Snapshot:
        previous = self.snapshot
        if not previous or not self._retrying():
            return await self.catalog.read()
        pending = tuple(replace(row.release, source_sha=None) for row in previous.entries if row.needs_attestation)
        checked = await self.catalog.recheck(pending)
        if not checked.entries:
            return checked
        updates = {row.release.id: row for row in checked.entries}
        entries = tuple(updates.get(row.release.id, row) for row in previous.entries)
        return replace(checked, entries=entries, retry_count=previous.retry_count + 1,
                       discovered_at=previous.discovered_at or previous.observed_at)

    def _keep_previous(self, result: Snapshot) -> bool:
        # Never mask an explicit rejection or a changed image with an older good listing.
        return all(row.status == "registry_unavailable" for row in result.entries) and super()._keep_previous(result)

    async def _publish(self, cache: Valkey | None, result: Snapshot) -> None:
        previous = self.snapshot
        by_id = {row.release.id: row for row in previous.entries} if previous else {}
        entries = tuple(_listing_entry(row, by_id.get(row.release.id), result.discovered_at is not None)
                        for row in result.entries)
        status = "ready" if all(row.status == "selectable" for row in entries) else "partial"
        await super()._publish(cache, replace(result, entries=entries, status=status))
