"""Bound the lifetime of official evidence; never authorize using stale data."""

from asyncio import Lock
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from .domain import (
    ArchiveArtifact,
    ArchiveCandidate,
    ArchiveReason,
    ArchiveSelectionConflict,
    ArchiveSnapshot,
    Entry,
    Release,
    Selection,
    Snapshot,
    select_archive,
    select_entry,
)
from .ports import OfficialArchiveSource, OfficialReleaseSource, ReleaseSourceUnavailable

_EVIDENCE_TTL = timedelta(minutes=10)
_FAILURE_TTL = timedelta(seconds=20)


class Catalog:
    def __init__(self, source: OfficialReleaseSource) -> None:
        self.source = source
        self.snapshot: Snapshot | None = None
        self._refresh = Lock()

    def _fresh(self, now: datetime) -> Snapshot | None:
        snapshot = self.snapshot
        if snapshot is None:
            return None
        failed = snapshot.status == "unavailable" or any(row.needs_attestation for row in snapshot.entries)
        ttl = _FAILURE_TTL if failed else _EVIDENCE_TTL
        return snapshot if now - snapshot.observed_at < ttl else None

    async def read(self) -> Snapshot:
        if cached := self._fresh(datetime.now(UTC)):
            return cached
        async with self._refresh:
            if cached := self._fresh(datetime.now(UTC)):
                return cached
            self.snapshot = await self._discover()
            return self.snapshot

    async def recheck(self, releases: tuple[Release, ...]) -> Snapshot:
        # A partial listing can never serve as installation evidence.
        async with self._refresh:
            result = await self._discover(releases)
            self.snapshot = None
            return result

    async def _discover(self, releases: tuple[Release, ...] | None = None) -> Snapshot:
        try:
            entries = await self.source.entries(releases) if releases else await self.source.entries()
        except ReleaseSourceUnavailable:
            return Snapshot(datetime.now(UTC), "unavailable", ())
        status = "ready" if all(row.status == "selectable" for row in entries) else "partial"
        return Snapshot(datetime.now(UTC), status, entries)

    async def resolve(self, choice: Selection) -> Entry:
        return select_entry(await self.read(), choice)


_ARCHIVE_PROOF_TTL = timedelta(minutes=10)
_ARCHIVE_METADATA_TTL = timedelta(minutes=10)
_ARCHIVE_CACHE_LENGTH = 16


@dataclass(frozen=True, slots=True)
class _CachedArchiveProof:
    expires_at: datetime
    result: ArchiveArtifact | ArchiveReason

    def unwrap(self) -> ArchiveArtifact:
        if isinstance(self.result, ArchiveArtifact):
            return self.result
        raise ArchiveSelectionConflict(self.result)


class ArchiveCatalog:
    """List metadata cheaply; download and verify only an explicitly prepared candidate."""

    def __init__(self, source: OfficialArchiveSource) -> None:
        self.source = source
        self.snapshot: ArchiveSnapshot | None = None
        self._refresh = Lock()
        self._verify = Lock()
        self._proofs: dict[ArchiveCandidate, _CachedArchiveProof] = {}

    def _fresh(self) -> ArchiveSnapshot | None:
        snapshot = self.snapshot
        if snapshot is None:
            return None
        ttl = _FAILURE_TTL if snapshot.status == "unavailable" else _ARCHIVE_METADATA_TTL
        return snapshot if datetime.now(UTC) - snapshot.observed_at < ttl else None

    async def read(self, *, refresh: bool = False) -> ArchiveSnapshot:
        async with self._refresh:
            if not refresh and (snapshot := self._fresh()):
                return snapshot
            self.snapshot = await self._discover()
            return self.snapshot

    async def _discover(self) -> ArchiveSnapshot:
        try:
            candidates = await self.source.candidates()
        except ReleaseSourceUnavailable:
            return ArchiveSnapshot(datetime.now(UTC), "unavailable", ())
        return ArchiveSnapshot(datetime.now(UTC), "ready", candidates)

    async def resolve(self, choice: Selection) -> ArchiveArtifact:
        # Serializing proof attempts bounds concurrent downloads and eliminates a duplicate
        # download while preserving the operator's metadata/digest confirmation.
        async with self._verify:
            candidate = select_archive(await self.read(refresh=True), choice)
            cached = self._proofs.get(candidate)
            if cached and cached.expires_at > datetime.now(UTC):
                return cached.unwrap()
            verified = await self._measure(candidate)
            self._remember(candidate, verified)
            return verified.unwrap()

    async def _measure(self, candidate: ArchiveCandidate) -> _CachedArchiveProof:
        try:
            artifact = await self.source.verify(candidate)
        except ArchiveSelectionConflict as error:
            return _CachedArchiveProof(datetime.now(UTC) + _FAILURE_TTL, error.reason)
        return _CachedArchiveProof(datetime.now(UTC) + _ARCHIVE_PROOF_TTL, artifact)

    def _remember(self, candidate: ArchiveCandidate, verified: _CachedArchiveProof) -> None:
        now = datetime.now(UTC)
        self._proofs = {key: proof for key, proof in self._proofs.items() if proof.expires_at > now}
        if len(self._proofs) >= _ARCHIVE_CACHE_LENGTH:
            del self._proofs[next(iter(self._proofs))]
        self._proofs[candidate] = verified
