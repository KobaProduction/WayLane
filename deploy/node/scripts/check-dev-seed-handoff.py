#!/usr/bin/env python3
"""Read-only preflight for the one-time DEV Agent seed -> official OCI Node handoff.

Normal pinned-image releases continue to use check-dev-node-release.py. This
one-off path requires a GitHub-published artifact SHA, not an artifact's own
claim of authenticity, and a fresh Agent WSS recovery observation.
"""
from __future__ import annotations

import argparse
import hmac
import io
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
import re
import zipfile

from node_release_evidence import (
    EvidenceError, amd64_child, checked_config_descriptor, exact_fields,
    integer, matches, need, official_image, parse_object, read_object, sha,
    validate_release, DIGEST, SHA40, SHA64,
)
NODE_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
CHALLENGE = re.compile(r"[0-9a-f]{32}")
CAPABILITY = re.compile(r"[a-z0-9][a-z0-9_.-]{0,79}")
FRESH_WINDOW = timedelta(seconds=60)
CLOCK_SKEW = timedelta(seconds=5)


def utc(value: object) -> datetime:
    need(isinstance(value, str) and len(value) <= 35 and
         (value.endswith("Z") or value.endswith("+00:00")), "UTC timestamp required")
    try:
        timestamp = datetime.fromisoformat(value)
    except ValueError as exc:
        raise EvidenceError("invalid UTC timestamp") from exc
    need(timestamp.tzinfo is not None and timestamp.utcoffset() == timedelta(0),
         "UTC timezone required")
    return timestamp


def fresh(timestamp: datetime, now: datetime) -> None:
    need(now - FRESH_WINDOW <= timestamp <= now + CLOCK_SKEW,
         "stale or future authenticated DEV observation")


DEV_ORIGIN = "https://dev.waylane.koba.nexus"
NODE_SEED = "waylane-node-seed:bootstrap"
SCHEMA = "waylane.dev-node-seed-handoff.v1"
ENVIRONMENT = "WayLane Development"
RESOURCE = "WayLane / Node"
SOURCE = "/deploy/node/discovery/docker-compose.yaml"
FIELDS = {
    "schema", "environment", "panel_origin", "resource", "deployment_source",
    "challenge", "observed_at", "session_transport", "enrollment",
    "operation", "recovery", "agent",
}
ENROLLMENT = {"node_uuid", "status", "last_seen_at", "node_image", "capabilities"}
OPERATION = {"node_uuid", "generation", "status", "phase", "image"}
RECOVERY = {"operation_id", "status", "phase", "image", "previous_image"}
AGENT = {"api_version", "image", "ghcr_pull_v1", "runtime_image_id"}
ARTIFACT_FILES = {
    "node-release-receipt.json", "node-index.json", "node-amd64-manifest.json",
}


def trusted_artifact(path: Path, expected_digest: str) -> dict:
    need(matches(SHA64, expected_digest), "independent GitHub artifact SHA required")
    need(path.is_file() and not path.is_symlink() and path.stat().st_size <= 1024 * 1024,
         "small regular GitHub Actions artifact required")
    raw = path.read_bytes()
    need(hmac.compare_digest(sha(raw), expected_digest), "GitHub Actions artifact SHA mismatch")
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            members = archive.infolist()
            need(len(members) == 3 and {item.filename for item in members} == ARTIFACT_FILES,
                 "unexpected or duplicate release artifact files")
            need(all(0 < item.file_size <= 64 * 1024 for item in members),
                 "oversized release evidence member")
            files = {item.filename: archive.read(item) for item in members}
    except (zipfile.BadZipFile, OSError, RuntimeError) as exc:
        raise EvidenceError("invalid GitHub Actions artifact") from exc
    receipt = validate_release(parse_object(files["node-release-receipt.json"]))
    index = parse_object(files["node-index.json"])
    manifest = parse_object(files["node-amd64-manifest.json"])
    need(receipt["image"].endswith("@sha256:" + sha(files["node-index.json"])),
         "release artifact OCI index does not match image")
    need(amd64_child(index) == receipt["platform_digest"] ==
         "sha256:" + sha(files["node-amd64-manifest.json"]),
         "release artifact Linux amd64 manifest does not match")
    config_digest, _ = checked_config_descriptor(manifest)
    need(receipt["config_digest"] == config_digest, "release config digest mismatch")
    return receipt


def verified_observation(doc: dict, expected: dict, now: datetime) -> datetime:
    exact_fields(doc, FIELDS, "unexpected seed-handoff observation fields")
    need(doc["schema"] == SCHEMA and doc["environment"] == ENVIRONMENT and
         doc["panel_origin"] == DEV_ORIGIN and doc["resource"] == RESOURCE and
         doc["deployment_source"] == SOURCE and
         doc["session_transport"] == "authenticated-binary-wss" and
         doc["challenge"] == expected["challenge"],
         "wrong DEV resource, WSS transport or operator challenge")
    observed = utc(doc["observed_at"])
    fresh(observed, now)
    registration = exact_fields(doc["enrollment"], ENROLLMENT, "unexpected enrollment fields")
    need(registration["node_uuid"] == expected["node_uuid"] and registration["status"] == "approved" and
         registration["node_image"] == NODE_SEED, "unapproved or wrong recovered DEV Node")
    caps = registration["capabilities"]
    need(isinstance(caps, list) and 1 <= len(caps) <= 128 and
         all(matches(CAPABILITY, cap) for cap in caps) and
         {"node.release.v1", "node.ghcr-pull.v1", "docker.rootless.inspect"} <= set(caps),
         "recovered Node lacks binary-WSS Agent release capabilities")
    last_seen = utc(registration["last_seen_at"])
    fresh(last_seen, now)
    need(last_seen <= observed + CLOCK_SKEW, "WSS heartbeat newer than observation")
    operation = exact_fields(doc["operation"], OPERATION, "unexpected Panel operation fields")
    need(operation == {"node_uuid": expected["node_uuid"], "generation": expected["generation"],
                       "status": "succeeded", "phase": "completed", "image": expected["old_image"]},
         "Panel generation or last pinned image has changed")
    recovery = exact_fields(doc["recovery"], RECOVERY, "unexpected Agent recovery fields")
    need(recovery == {"operation_id": expected["recovery_id"], "status": "succeeded",
                      "phase": "completed", "image": NODE_SEED, "previous_image": expected["old_image"]},
         "Agent seed recovery has not completed with the old pinned rollback image")
    agent = exact_fields(doc["agent"], AGENT, "unexpected private Agent fields")
    need(agent == {"api_version": 1, "image": NODE_SEED, "ghcr_pull_v1": True,
                   "runtime_image_id": expected["agent_image_id"]},
         "Agent private runtime has changed or lacks GHCR pull grants")
    return min(observed, last_seen) + FRESH_WINDOW


def make_plan(observation: dict, raw: bytes, release: dict,
              expected: dict, now: datetime) -> dict:
    need(matches(NODE_UUID, expected["node_uuid"]) and matches(CHALLENGE, expected["challenge"]),
         "verified DEV Node UUID and fresh operator challenge required")
    need(integer(expected["generation"], 1) and official_image(expected["old_image"]) and
         matches(NODE_UUID, expected["recovery_id"]), "pinned rollback and Agent recovery ID required")
    need(matches(DIGEST, expected["agent_image_id"]) and matches(SHA40, expected["source_sha"]) and
         integer(expected["run_id"], 1), "trusted Agent image, release source and run required")
    need(matches(SHA64, expected["observation_sha"]) and
         hmac.compare_digest(sha(raw), expected["observation_sha"]),
         "independent observation checksum mismatch")
    valid_through = verified_observation(observation, expected, now)
    need(release["source_sha"] == expected["source_sha"] and
         release["run_id"] == expected["run_id"] and
         release["image"] == expected["new_image"] and
         release["tag"] == expected["tag"] and
         release["image"] != expected["old_image"],
         "GitHub release does not match the reviewed immutable DEV target")
    return {
        "state": "dry_run_operator_review_required", "mutation_performed": False,
        "panel_origin": DEV_ORIGIN, "node_uuid": expected["node_uuid"],
        "valid_through_utc": valid_through.isoformat(),
        "method": "POST",
        "path": f"/api/node-registry/nodes/{expected['node_uuid']}/operation",
        "body": {"action": "update", "expected_generation": expected["generation"],
                 "image": expected["new_image"]},
        "expected": {
            "next_generation": expected["generation"] + 1,
            "old_node_image": NODE_SEED, "Agent_image_id": expected["agent_image_id"],
            "fresh_authenticated_binary_WSS_and_managed_Core_readback": True,
            "WSS_confirmed_rollback_if_update_fails": True,
        },
    }


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    for name in ("observation", "artifact", "artifact-sha256", "observation-sha256",
                 "node-uuid", "challenge", "old-image", "agent-image-id",
                 "recovery-id", "source-sha", "new-image", "tag"):
        p.add_argument("--" + name, required=True)
    p.add_argument("--generation", type=int, required=True)
    p.add_argument("--run-id", type=int, required=True)
    args = p.parse_args()
    expected = {
        "observation_sha": args.observation_sha256, "node_uuid": args.node_uuid,
        "challenge": args.challenge, "old_image": args.old_image,
        "agent_image_id": args.agent_image_id, "recovery_id": args.recovery_id,
        "source_sha": args.source_sha, "new_image": args.new_image,
        "tag": args.tag, "generation": args.generation, "run_id": args.run_id,
    }
    try:
        observation, raw = read_object(Path(args.observation))
        release = trusted_artifact(Path(args.artifact), args.artifact_sha256)
        result = make_plan(observation, raw, release, expected, datetime.now(UTC))
        print(json.dumps(result, indent=2, sort_keys=True))
    except (EvidenceError, ValueError, OSError) as exc:
        p.exit(2, "Seed handoff preflight rejected: " + str(exc) + "\n")


if __name__ == "__main__":
    main()
