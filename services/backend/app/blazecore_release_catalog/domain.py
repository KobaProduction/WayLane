"""Operator selection is a compare-and-swap over a verified official release."""

import re
from dataclasses import dataclass
from datetime import datetime
from hashlib import sha256
from typing import ClassVar, Literal

OFFICIAL_REPOSITORY = "KobaProduction/BlazeCore"
OFFICIAL_IMAGE = "ghcr.io/kobaproduction/blazecore"
SOURCE_SHA = re.compile(r"[0-9a-f]{40}")
OCI_DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
RELEASE_TAG = re.compile(r"v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*))?")
type Channel = Literal["stable", "prerelease", "nightly"]
type Availability = Literal["selectable", "registry_unavailable", "unverified"]
type Status = Literal["ready", "partial", "unavailable"]


@dataclass(frozen=True, slots=True)
class Release:
    id: str
    tag: str
    channel: Channel
    published_at: datetime
    source_sha: str | None = None

    @property
    def version(self) -> str:
        return self.tag.removeprefix("v")


@dataclass(frozen=True, slots=True)
class Entry:
    release: Release
    status: Availability
    digest: str | None = None
    reason: str | None = None
    pending_digest: str | None = None

    @property
    def needs_attestation(self) -> bool:
        return self.release.channel == "stable" and (
            self.pending_digest is not None or self.reason == "official_attestation_unverified"
        )

    @property
    def image(self) -> str | None:
        return f"{OFFICIAL_IMAGE}@{self.digest}" if self.digest else None


@dataclass(frozen=True, slots=True)
class Snapshot:
    observed_at: datetime
    status: Status
    entries: tuple[Entry, ...]
    discovered_at: datetime | None = None
    retry_count: int = 0

    @property
    def revision(self) -> str:
        rows = (self.status, *(
            (entry.release.id, entry.release.tag, entry.release.channel,
             entry.release.source_sha, entry.digest, entry.status, entry.reason)
            for entry in self.entries
        ))
        return sha256(repr(rows).encode()).hexdigest()


class SelectionConflict(ValueError):
    """The reviewed catalog entry cannot be used for an official deploy."""


@dataclass(frozen=True, slots=True)
class Selection:
    entry_id: str
    catalog_revision: str
    digest: str


def select_entry(snapshot: Snapshot, choice: Selection) -> Entry:
    if snapshot.status == "unavailable" or snapshot.revision != choice.catalog_revision:
        raise SelectionConflict("Refresh the official BlazeCore release catalog")
    candidate = next((entry for entry in snapshot.entries if entry.release.id == choice.entry_id), None)
    if candidate is None or candidate.status != "selectable" or candidate.digest != choice.digest:
        raise SelectionConflict("The selected official BlazeCore release is not verified")
    return candidate


ARCHIVE_PROVIDER = "github_linux_amd64_archive_v1"
ARCHIVE_NAME = "blazecore-linux-amd64.tar.gz"
ARCHIVE_MAX_SIZE = 32 * 1024 * 1024
ARCHIVE_ASSET_ID_MAX = (1 << 53) - 1
ARCHIVE_DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
ARCHIVE_LAUNCHER_IMAGE = (
    "gcr.io/distroless/cc-debian13@sha256:c1d567fe26771fdc8e105374fd74518b8c0b0835854e50002155f8bf0c5b3136"
)
ARCHIVE_TAG = re.compile(r"v(?:0|[1-9][0-9]*)\.[1-9][0-9]*")
type ArchiveReason = Literal[
    "catalog_unavailable", "catalog_changed", "release_unavailable", "archive_unavailable",
    "archive_digest_mismatch", "archive_attestation_unverified",
]


class ArchiveSelectionConflict(ValueError):
    """Fixed reason safe to expose without including external diagnostic content."""

    def __init__(self, reason: ArchiveReason) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True, slots=True)
class ArchiveCandidate:
    # Metadata from GitHub Releases. This is not authorization to install.
    release: Release
    asset_id: int
    asset_name: str
    asset_size: int
    archive_digest: str


@dataclass(frozen=True, slots=True)
class ArchiveArtifact:
    # Only emitted after measuring the exact bytes and verifying official provenance.
    provider: ClassVar[str] = ARCHIVE_PROVIDER
    release_id: str
    tag: str
    version: str
    source_sha: str
    asset_id: int
    asset_name: str
    asset_size: int
    archive_digest: str
    launcher_image: str = ARCHIVE_LAUNCHER_IMAGE


@dataclass(frozen=True, slots=True)
class ArchiveSnapshot:
    observed_at: datetime
    status: Literal["ready", "unavailable"]
    candidates: tuple[ArchiveCandidate, ...]

    @property
    def revision(self) -> str:
        # Keep the archive CAS independent of OCI availability and observation time.
        rows = (ARCHIVE_PROVIDER, ARCHIVE_LAUNCHER_IMAGE, self.status, self.candidates)
        return sha256(repr(rows).encode()).hexdigest()


def select_archive(snapshot: ArchiveSnapshot, choice: Selection) -> ArchiveCandidate:
    if snapshot.status == "unavailable":
        raise ArchiveSelectionConflict("catalog_unavailable")
    if choice.catalog_revision != snapshot.revision:
        raise ArchiveSelectionConflict("catalog_changed")
    candidate = next((row for row in snapshot.candidates if row.release.id == choice.entry_id), None)
    if candidate is None:
        raise ArchiveSelectionConflict("release_unavailable")
    if choice.digest != candidate.archive_digest:
        raise ArchiveSelectionConflict("catalog_changed")
    return candidate
