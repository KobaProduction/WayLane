#!/usr/bin/env python3
"""Build a dry-run plan for one already approved WayLane DEV Node update."""

from __future__ import annotations

import argparse
import hmac
import json
import re
import sys
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from node_release_evidence import (
    SHA40, SHA64, EvidenceError, exact_fields, integer, matches, need, official_image,
    read_object, sha, validate_release,
)

DEV_ORIGIN = "https://dev.waylane.koba.nexus"
DEV_RESOURCE = "WayLane / Node"
DEV_SCOPE = "WayLane Development"
DEV_DEPLOYMENT_SOURCE = "/deploy/node/discovery/docker-compose.yaml"
DEV_SCHEMA = "waylane.dev-node-operator-observation.v1"
AUTHENTICATED_SESSION = "authenticated-binary-wss"
LIFECYCLE = "node.release.v1"
NODE_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
CHALLENGE = re.compile(r"[0-9a-f]{32}")
FRESH_WINDOW = timedelta(seconds=60)
CLOCK_SKEW = timedelta(seconds=5)
CAPABILITY = re.compile(r"[a-z0-9][a-z0-9_.-]{0,79}")
OPERATION_PHASE = {"idle": "idle", "succeeded": "completed", "rolled_back": "rollback"}
SNAPSHOT = {
    "schema", "environment", "panel_origin", "resource", "deployment_source",
    "challenge", "observed_at", "session_transport", "enrollment", "operation",
}
ENROLLMENT = {"node_uuid", "status", "last_seen_at", "node_image", "capabilities"}
OPERATION = {"node_uuid", "generation", "status", "phase"}


@dataclass(frozen=True)
class Intent:
    """Independent expected values, never derived from submitted JSON."""

    origin: str
    node_uuid: str
    challenge: str
    expected_generation: int
    current_image: str
    expected_source_sha: str
    trusted_receipt_sha256: str
    trusted_observation_sha256: str


def validate_intent(intent: Intent) -> None:
    need(intent.origin == DEV_ORIGIN, "only the documented WayLane DEV ingress is permitted")
    need(matches(NODE_UUID, intent.node_uuid), "an exact approved DEV Node UUID is required")
    need(matches(CHALLENGE, intent.challenge), "a new operator challenge is required")
    need(integer(intent.expected_generation), "current Node operation generation is required")
    need(official_image(intent.current_image), "immutable official current Node required for rollback")
    need(matches(SHA40, intent.expected_source_sha), "accepted full build source commit required")
    need(matches(SHA64, intent.trusted_receipt_sha256), "independently verified release receipt checksum required")
    need(matches(SHA64, intent.trusted_observation_sha256), "trusted DEV observation checksum required")


def utc(text: object) -> datetime:
    need(isinstance(text, str) and len(text) <= 35 and (text.endswith("Z") or text.endswith("+00:00")),
         "trusted UTC observation timestamp required")
    try:
        value = datetime.fromisoformat(text)
    except ValueError as err:
        raise EvidenceError("invalid UTC observation timestamp") from err
    need(value.tzinfo is not None and value.utcoffset() == timedelta(0), "invalid observation timezone")
    return value


def fresh(value: datetime, now: datetime) -> None:
    need(now - FRESH_WINDOW <= value <= now + CLOCK_SKEW, "stale or future DEV observation")


def validate_deployment(observation: dict[str, Any], intent: Intent) -> None:
    exact_fields(observation, SNAPSHOT, "unexpected fields in trusted DEV observation")
    expected = {
        "schema": DEV_SCHEMA, "environment": DEV_SCOPE, "panel_origin": intent.origin,
        "resource": DEV_RESOURCE, "deployment_source": DEV_DEPLOYMENT_SOURCE,
        "session_transport": AUTHENTICATED_SESSION, "challenge": intent.challenge,
    }
    need(all(observation[key] == value for key, value in expected.items()),
         "DEV resource, origin, control session or operator challenge not confirmed")


def enrollment_time(enrollment: object, intent: Intent, now: datetime) -> datetime:
    data = exact_fields(enrollment, ENROLLMENT, "unexpected or sensitive enrollment fields")
    need(data["node_uuid"] == intent.node_uuid and data["status"] == "approved", "wrong or unapproved DEV Node")
    need(data["node_image"] == intent.current_image, "current approved rollback image has changed")
    caps = data["capabilities"]
    need(isinstance(caps, list) and 1 <= len(caps) <= 128 and all(matches(CAPABILITY, cap) for cap in caps),
         "invalid authorized Node capability observation")
    need(LIFECYCLE in caps and "docker.rootless.inspect" in caps, "existing Agent v1 rootless lifecycle is unavailable")
    last_seen = utc(data["last_seen_at"])
    fresh(last_seen, now)
    return last_seen


def validate_operation(operation: object, intent: Intent) -> None:
    data = exact_fields(operation, OPERATION, "unexpected Node operation fields")
    need(data["node_uuid"] == intent.node_uuid, "Node operation belongs to another enrollment")
    need(integer(data["generation"]) and data["generation"] == intent.expected_generation,
         "Node operation generation changed; refresh before approval")
    status = data["status"]
    need(isinstance(status, str) and status in OPERATION_PHASE and data["phase"] == OPERATION_PHASE[status],
         "Node has an active or unverified prior operation")
    need((data["status"] == "idle") == (data["generation"] == 0), "Node operation snapshot inconsistent")


def observation_expiry(observation: dict[str, Any], intent: Intent, now: datetime) -> datetime:
    validate_deployment(observation, intent)
    measured = utc(observation["observed_at"])
    fresh(measured, now)
    last_seen = enrollment_time(observation["enrollment"], intent, now)
    need(last_seen <= measured + CLOCK_SKEW, "heartbeat was not part of the observed enrollment")
    validate_operation(observation["operation"], intent)
    return min(measured, last_seen) + FRESH_WINDOW


def check_release(raw: bytes, release: dict[str, Any], intent: Intent) -> str:
    need(hmac.compare_digest(sha(raw), intent.trusted_receipt_sha256), "release receipt checksum mismatch")
    validate_release(release)
    need(release["source_sha"] == intent.expected_source_sha, "receipt is not for the accepted build source")
    need(release["image"] != intent.current_image, "DEV Node already uses this immutable image")
    return release["image"]


def make_plan(intent: Intent, observation: dict[str, Any], observation_raw: bytes,
              release: dict[str, Any], raw: bytes, now: datetime) -> dict[str, Any]:
    validate_intent(intent)
    need(hmac.compare_digest(sha(observation_raw), intent.trusted_observation_sha256), "DEV observation checksum mismatch")
    expires = observation_expiry(observation, intent, now)
    image = check_release(raw, release, intent)
    operation = f"/api/node-registry/nodes/{intent.node_uuid}/operation"
    return {
        "state": "dry_run_operator_review_required", "mutation_performed": False, "panel_origin": DEV_ORIGIN,
        "node_uuid": intent.node_uuid, "valid_through_utc": expires.isoformat(), "method": "POST", "path": operation,
        "required_authorization": "nodes:update", "source_sha": release["source_sha"],
        "body": {"action": "update", "expected_generation": intent.expected_generation, "image": image},
        "readbacks": canary_readbacks(operation, intent, image),
    }


def canary_readbacks(path: str, intent: Intent, image: str) -> dict[str, Any]:
    return {
        "operation_path": path,
        "queued": {"status": "pending", "generation": intent.expected_generation + 1, "image": image,
                   "require_operation_uuid": True},
        "success": {"status": "succeeded", "phase": "completed", "image": image,
                    "previous_image": intent.current_image, "same_authenticated_enrollment": True,
                    "fresh_wss_and_exact_reported_node_image": True, "agent_must_not_change": True,
                    "check_existing_core_and_synthetic_subscription_traffic": True},
        "rollback": {"old_node_pin": intent.current_image, "require_fresh_wss_original_image": True,
                     "never_reuse_stale_generation": True, "never_accept_unknown_rollback": True},
    }


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(description=__doc__)
    root.add_argument("--observation", required=True, type=Path)
    root.add_argument("--release-receipt", required=True, type=Path)
    root.add_argument("--dev-origin", required=True)
    root.add_argument("--node-uuid", required=True)
    root.add_argument("--challenge", required=True)
    root.add_argument("--expected-generation", required=True, type=int)
    root.add_argument("--current-image", required=True)
    root.add_argument("--expected-source-sha", required=True)
    root.add_argument("--trusted-receipt-sha256", required=True)
    root.add_argument("--trusted-observation-sha256", required=True)
    return root


def main() -> int:
    args = parser().parse_args()
    intent = Intent(args.dev_origin, args.node_uuid, args.challenge, args.expected_generation, args.current_image,
                    args.expected_source_sha, args.trusted_receipt_sha256, args.trusted_observation_sha256)
    try:
        evidence, observed = read_object(args.observation)
        release, raw = read_object(args.release_receipt)
        result = make_plan(intent, evidence, observed, release, raw, datetime.now(UTC))
        print(json.dumps(result, indent=2, sort_keys=True))
        return 0
    except EvidenceError as err:
        print(f"DEV Node preflight rejected: {err}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
