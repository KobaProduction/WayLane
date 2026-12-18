"""Exact active identity for an explicitly prepared official native archive."""

import re
from dataclasses import asdict, dataclass

from .official import official_seed

ARCHIVE_PROVIDER = "github_linux_amd64_archive_v1"
ARCHIVE_CAPABILITY = "blazecore.official-archive.v1"
ARCHIVE_ACTIVATION_CAPABILITY = "blazecore.replacement-activation.v1"
ARCHIVE_RECORD_VERSION = 2
ARCHIVE_ASSET = "blazecore-linux-amd64.tar.gz"
ARCHIVE_LAUNCHER = (
    "gcr.io/distroless/cc-debian13@sha256:"
    "c1d567fe26771fdc8e105374fd74518b8c0b0835854e50002155f8bf0c5b3136"
)
ARCHIVE_SIZE_LIMIT = 32 * 1024 * 1024

_RELEASE = re.compile(r"gh:[1-9][0-9]{0,20}")
_VERSION = re.compile(r"(?:0|[1-9][0-9]*)[.][1-9][0-9]*")
_SOURCE = re.compile(r"[0-9a-f]{40}")
_DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
_FIELDS = frozenset({
    "provider", "release_id", "tag", "version", "source_sha", "asset_id", "asset_name",
    "asset_size", "archive_digest", "launcher_image",
})


@dataclass(frozen=True, slots=True)
class ArchiveIdentity:
    provider: str
    release_id: str
    tag: str
    version: str
    source_sha: str
    asset_id: int
    asset_name: str
    asset_size: int
    archive_digest: str
    launcher_image: str


@dataclass(frozen=True, slots=True)
class ActiveArchive:
    release: ArchiveIdentity
    executable_digest: str


def _matches(pattern: re.Pattern, value: object) -> bool:
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _valid_asset(row: dict) -> bool:
    return (
        row["provider"] == ARCHIVE_PROVIDER and row["asset_name"] == ARCHIVE_ASSET
        and row["launcher_image"] == ARCHIVE_LAUNCHER
        and type(row["asset_id"]) is int and 0 < row["asset_id"] < 2**53
        and type(row["asset_size"]) is int and 0 < row["asset_size"] <= ARCHIVE_SIZE_LIMIT
    )


def parse_archive_identity(row: object) -> ArchiveIdentity | None:
    if not isinstance(row, dict) or row.keys() != _FIELDS or not _valid_asset(row):
        return None
    if not _matches(_RELEASE, row["release_id"]) or not _matches(_SOURCE, row["source_sha"]):
        return None
    version = row["version"]
    if not _matches(_VERSION, version) or len(version) > 32 or row["tag"] != "v" + version:
        return None
    if not _matches(_DIGEST, row["archive_digest"]):
        return None
    return ArchiveIdentity(**row)


def encode_archive_config(artifact: dict, executable_digest: str) -> dict:
    release = parse_archive_identity(artifact)
    if release is None or not _matches(_DIGEST, executable_digest):
        raise ValueError("Invalid measured BlazeCore archive identity")
    return {
        "record_version": ARCHIVE_RECORD_VERSION, "provider": ARCHIVE_PROVIDER,
        "release": asdict(release), "executable_digest": executable_digest, "seed": official_seed(),
    }


def decode_archive_config(config: object) -> ActiveArchive | None:
    if not isinstance(config, dict) or config.keys() != {"record_version", "provider", "release", "executable_digest", "seed"}:
        return None
    if type(config["record_version"]) is not int or config["record_version"] != ARCHIVE_RECORD_VERSION:
        return None
    if config["provider"] != ARCHIVE_PROVIDER or config["seed"] != official_seed():
        return None
    release = parse_archive_identity(config["release"])
    if release is None or not _matches(_DIGEST, config["executable_digest"]):
        return None
    return ActiveArchive(release, config["executable_digest"])
