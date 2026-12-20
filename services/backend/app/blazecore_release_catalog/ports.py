"""Official release metadata and OCI proof are separate from transport."""

from typing import Protocol

from .domain import ArchiveArtifact, ArchiveCandidate, Entry, Release


class ReleaseSourceUnavailable(RuntimeError):
    """Official release discovery cannot currently refresh."""


class OfficialReleaseSource(Protocol):
    async def entries(self, releases: tuple[Release, ...] | None = None) -> tuple[Entry, ...]: ...


class OfficialArchiveSource(Protocol):
    async def candidates(self) -> tuple[ArchiveCandidate, ...]: ...

    async def verify(self, candidate: ArchiveCandidate) -> ArchiveArtifact: ...
