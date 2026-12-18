"""Strict, secret-free evidence shared by Node release CI and DEV planning."""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any

SOURCE = "kobaproduction/waylane"
REPOSITORY = "ghcr.io/kobaproduction/waylane-node"
WORKFLOW = ".github/workflows/node-release.yml"
RECEIPT_SCHEMA = "waylane.node-release-ci.v1"
IMPLEMENTATION_INDEX = frozenset({
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
})
MANIFEST = frozenset({
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
})
SHA40 = re.compile(r"[0-9a-f]{40}")
SHA64 = re.compile(r"[0-9a-f]{64}")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
TAG = re.compile(r"node-v[0-9]+\.[0-9]+\.[0-9]+(?:[-.][A-Za-z0-9]+)*")
RECEIPT_FIELDS = {
    "schema", "source_repository", "workflow", "tag", "source_sha", "image",
    "platform", "platform_digest", "config_digest", "run_id", "run_attempt",
}


class EvidenceError(ValueError):
    """Fixed diagnostic message. Never echo untrusted records."""


def need(value: object, reason: str) -> None:
    if not value:
        raise EvidenceError(reason)


def matches(pattern: re.Pattern[str], value: object) -> bool:
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def integer(value: object, minimum: int = 0) -> bool:
    return type(value) is int and minimum <= value <= (1 << 53) - 1


def official_image(value: object) -> bool:
    prefix = REPOSITORY + "@"
    return isinstance(value, str) and value.startswith(prefix) and matches(DIGEST, value[len(prefix):])


def sha(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def unique_object(items: list[tuple[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in items:
        need(key not in out, "duplicate JSON key")
        out[key] = value
    return out


def reject_constant(_: str) -> None:
    raise EvidenceError("non-finite JSON value")


def read_object(path: Path, limit: int = 64 * 1024) -> tuple[dict[str, Any], bytes]:
    try:
        need(path.is_file() and not path.is_symlink(), "regular evidence file required")
        with path.open("rb") as file:
            raw = file.read(limit + 1)
        need(len(raw) <= limit, "evidence file too large")
        value = json.loads(raw, object_pairs_hook=unique_object, parse_constant=reject_constant)
        need(isinstance(value, dict), "evidence JSON object required")
        return value, raw
    except (OSError, UnicodeError, json.JSONDecodeError, RecursionError) as err:
        raise EvidenceError("cannot read evidence JSON") from err


def exact_fields(record: object, keys: set[str], reason: str) -> dict[str, Any]:
    need(isinstance(record, dict) and record.keys() == keys, reason)
    return record


def validate_release(data: dict[str, Any]) -> dict[str, Any]:
    exact_fields(data, RECEIPT_FIELDS, "release receipt fields do not match schema")
    need(data["schema"] == RECEIPT_SCHEMA, "unsupported release receipt schema")
    need(data["source_repository"] == SOURCE and data["workflow"] == WORKFLOW, "untrusted release job")
    need(matches(TAG, data["tag"]) and matches(SHA40, data["source_sha"]), "invalid release tag or source commit")
    need(data["platform"] == "linux/amd64" and official_image(data["image"]), "official immutable amd64 Node required")
    need(matches(DIGEST, data["platform_digest"]) and matches(DIGEST, data["config_digest"]), "invalid OCI child digest")
    need(data["image"].split("@")[1] != data["platform_digest"], "required OCI index and child are not distinct")
    need(integer(data["run_id"], 1) and integer(data["run_attempt"], 1), "invalid originating CI run")
    return data


def amd64_child(index: dict[str, Any]) -> str:
    media_type = index.get("mediaType")
    need(index.get("schemaVersion") == 2 and isinstance(media_type, str) and media_type in IMPLEMENTATION_INDEX,
         "published Node OCI index required")
    descriptors = index.get("manifests")
    need(isinstance(descriptors, list) and 1 <= len(descriptors) <= 8, "invalid OCI index descriptors")
    real = [item for item in descriptors if platform_matches(item)]
    need(len(real) == 1, "unique Linux amd64 Node image required")
    digest = real[0].get("digest")
    need(isinstance(real[0].get("mediaType"), str) and real[0]["mediaType"] in MANIFEST, "unapproved Node child manifest type")
    need(matches(DIGEST, digest), "invalid Linux amd64 manifest digest")
    need(all(item is real[0] or provenance_descriptor(item, digest) for item in descriptors),
         "unexpected additional runnable image or invalid provenance descriptor")
    return digest


def platform_matches(item: object) -> bool:
    if not isinstance(item, dict) or not isinstance(item.get("platform"), dict):
        return False
    return item["platform"].get("os") == "linux" and item["platform"].get("architecture") == "amd64"


def provenance_descriptor(item: object, digest: str) -> bool:
    if not isinstance(item, dict) or not isinstance(item.get("annotations"), dict):
        return False
    annotation = item["annotations"]
    return (matches(DIGEST, item.get("digest"))
            and annotation.get("vnd.docker.reference.type") == "attestation-manifest"
            and annotation.get("vnd.docker.reference.digest") == digest)


def published_release(
    index_file: Path, manifest_file: Path, config_file: Path, data: dict[str, Any],
) -> dict[str, Any]:
    index, index_bytes = read_object(index_file)
    need(official_image(data.get("image")), "unexpected OCI subject")
    need(data["image"].endswith("@sha256:" + sha(index_bytes)), "published index digest mismatch")
    child = amd64_child(index)
    manifest, manifest_bytes = read_object(manifest_file)
    media_type = manifest.get("mediaType")
    need(child == "sha256:" + sha(manifest_bytes) and manifest.get("schemaVersion") == 2
         and isinstance(media_type, str) and media_type in MANIFEST, "published Linux amd64 manifest digest mismatch")
    descriptor = manifest.get("config")
    need(isinstance(descriptor, dict) and matches(DIGEST, descriptor.get("digest")), "invalid image config descriptor")
    config, _ = read_object(config_file, 1024 * 1024)
    need(config.get("Id") == descriptor["digest"], "pulled Node image config digest mismatch")
    check_config(config, data["source_sha"])
    return validate_release({**data, "platform_digest": child, "config_digest": descriptor["digest"]})


def check_config(config: dict[str, Any], source: str) -> None:
    need(config.get("Os") == "linux" and config.get("Architecture") == "amd64", "image config platform mismatch")
    runtime = config.get("Config")
    labels = runtime.get("Labels") if isinstance(runtime, dict) else None
    need(isinstance(labels, dict) and labels.get("org.opencontainers.image.revision") == source,
         "published OCI image source revision does not match checked-out source")
    need(runtime.get("Entrypoint") == ["/usr/local/bin/waylane-node"] and runtime.get("User") == "1000:1000",
         "published image is not the existing independently replaceable Node")
