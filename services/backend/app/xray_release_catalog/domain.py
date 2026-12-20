"""Trusted-registry image integrity is distinct from signed source provenance."""

import re
from dataclasses import dataclass
from datetime import datetime
from hashlib import sha256
from typing import ClassVar, Literal

PACKAGE = "ghcr.io/xtls/xray-core"
PROVIDER = "xtls_oci_v1"
PROOF_TIER = "official_registry_digest"
VERSION = re.compile(r"(?:0|[1-9][0-9]{0,3})(?:\.(?:0|[1-9][0-9]{0,3})){2}")
PIN = re.compile(r"sha256:[0-9a-f]{64}")
SOURCE = re.compile(r"[0-9a-f]{40}")
RELEASE_ID = re.compile(r"gh:[1-9][0-9]{0,20}")
type Channel = Literal["stable", "prerelease", "nightly"]
type Availability = Literal["preparable", "unverified", "unavailable"]
type Status = Literal["ready", "partial", "unavailable"]


@dataclass(frozen=True, slots=True)
class Release:
    id: str
    tag: str
    version: str
    channel: Channel
    published_at: datetime


@dataclass(frozen=True, slots=True)
class Artifact:
    provider: ClassVar[str] = PROVIDER
    image: str
    version: str
    source_sha: str


@dataclass(frozen=True, slots=True)
class Entry:
    release: Release
    status: Availability
    reason: str | None = None
    source_sha: str | None = None
    artifact: Artifact | None = None


@dataclass(frozen=True, slots=True)
class Snapshot:
    observed_at: datetime
    status: Status
    entries: tuple[Entry, ...]

    @property
    def revision(self) -> str:
        # Keep the effective child-only pin and exact channel in the reviewed revision.
        return sha256(repr((PROVIDER, PROOF_TIER, self.status, self.entries)).encode()).hexdigest()


class SelectionConflict(ValueError):
    """Fixed safe conflict reason, no registry response content."""


def select_artifact(snapshot: Snapshot, release_id: str, revision: str) -> Artifact:
    if snapshot.status == "unavailable":
        raise SelectionConflict("catalog_unavailable")
    if snapshot.revision != revision:
        raise SelectionConflict("catalog_changed")
    entry = next((candidate for candidate in snapshot.entries if candidate.release.id == release_id), None)
    if entry is None or entry.status != "preparable" or entry.artifact is None:
        raise SelectionConflict("release_unavailable")
    return entry.artifact
