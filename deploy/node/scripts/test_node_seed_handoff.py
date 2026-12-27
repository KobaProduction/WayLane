"""Offline proof of isolated seed handoff from the existing private Agent."""
from __future__ import annotations

import importlib.machinery
import importlib.util
import io
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
import tempfile
import unittest
import zipfile

import node_release_evidence as evidence

SCRIPT = Path(__file__).with_name("check-dev-seed-handoff.py")
LOADER = importlib.machinery.SourceFileLoader("waylane_dev_seed_handoff", str(SCRIPT))
SPEC = importlib.util.spec_from_loader(LOADER.name, LOADER)
assert SPEC is not None
handoff = importlib.util.module_from_spec(SPEC)
LOADER.exec_module(handoff)

NOW = datetime(2026, 12, 27, 23, 16, tzinfo=UTC)
NODE = "2929429b-9677-4128-81e1-001156490484"
RECOVERY = "c252a580-92ce-46f6-b68f-581e5b1b31ba"
CHALLENGE = "a" * 32
OLD = evidence.REPOSITORY + "@sha256:" + "1" * 64
SOURCE_SHA = "f" * 40
AGENT_IMAGE = "sha256:" + "b" * 64


def raw(value: dict) -> bytes:
    return json.dumps(value, separators=(",", ":"), sort_keys=True).encode()


def receipt_files() -> tuple[dict, dict[str, bytes]]:
    config = "sha256:" + "c" * 64
    manifest = raw({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json",
                    "config": {"digest": config, "size": 128}})
    child = "sha256:" + evidence.sha(manifest)
    index = raw({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json",
                 "manifests": [{"mediaType": "application/vnd.oci.image.manifest.v1+json",
                                "digest": child, "platform": {"os": "linux", "architecture": "amd64"}}]})
    image = evidence.REPOSITORY + "@sha256:" + evidence.sha(index)
    receipt = {"schema": evidence.RECEIPT_SCHEMA, "source_repository": evidence.SOURCE,
               "workflow": evidence.WORKFLOW, "tag": "node-v0.2", "source_sha": SOURCE_SHA,
               "image": image, "platform": "linux/amd64", "platform_digest": child,
               "config_digest": config, "run_id": 42, "run_attempt": 1}
    return receipt, {"node-release-receipt.json": raw(receipt),
                     "node-index.json": index, "node-amd64-manifest.json": manifest}


def observation() -> dict:
    return {
        "schema": handoff.SCHEMA, "environment": handoff.ENVIRONMENT,
        "panel_origin": handoff.DEV_ORIGIN, "resource": handoff.RESOURCE,
        "deployment_source": handoff.SOURCE,
        "challenge": CHALLENGE, "observed_at": NOW.isoformat(),
        "session_transport": "authenticated-binary-wss",
        "enrollment": {
            "node_uuid": NODE, "status": "approved", "last_seen_at": NOW.isoformat(),
            "node_image": handoff.NODE_SEED,
            "capabilities": ["node.release.v1", "node.ghcr-pull.v1", "docker.rootless.inspect"],
        },
        "operation": {"node_uuid": NODE, "generation": 8, "status": "succeeded",
                      "phase": "completed", "image": OLD},
        "recovery": {"operation_id": RECOVERY, "status": "succeeded", "phase": "completed",
                     "image": handoff.NODE_SEED, "previous_image": OLD},
        "agent": {"api_version": 1, "image": handoff.NODE_SEED,
                  "ghcr_pull_v1": True, "runtime_image_id": AGENT_IMAGE},
    }


def intent(image: str, obs: dict) -> dict:
    return {"node_uuid": NODE, "challenge": CHALLENGE, "generation": 8,
            "old_image": OLD, "agent_image_id": AGENT_IMAGE, "recovery_id": RECOVERY,
            "source_sha": SOURCE_SHA, "new_image": image, "tag": "node-v0.2",
            "run_id": 42, "observation_sha": evidence.sha(raw(obs))}


class SeedHandoffTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.artifact = Path(temporary.name) / "artifact.zip"
        self.receipt, files = receipt_files()
        with zipfile.ZipFile(self.artifact, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, value in files.items():
                archive.writestr(name, value)
        self.artifact_sha = evidence.sha(self.artifact.read_bytes())
        self.snapshot = observation()
        self.expected = intent(self.receipt["image"], self.snapshot)

    def plan(self, snapshot: dict | None = None, overrides: dict | None = None) -> dict:
        item = snapshot if snapshot is not None else self.snapshot
        expected = {**self.expected, "observation_sha": evidence.sha(raw(item)), **(overrides or {})}
        release = handoff.trusted_artifact(self.artifact, self.artifact_sha)
        return handoff.make_plan(item, raw(item), release, expected, NOW)

    def test_seed_to_official_node_plan_is_read_only(self):
        plan = self.plan()
        self.assertFalse(plan["mutation_performed"])
        self.assertEqual(plan["body"], {"action": "update", "expected_generation": 8,
                                        "image": self.receipt["image"]})
        self.assertEqual(plan["expected"]["old_node_image"], handoff.NODE_SEED)
        self.assertEqual(plan["expected"]["next_generation"], 9)

    def test_authenticated_github_artifact_integrity(self):
        self.assertEqual(handoff.trusted_artifact(self.artifact, self.artifact_sha), self.receipt)
        with self.assertRaises(evidence.EvidenceError):
            handoff.trusted_artifact(self.artifact, "f" * 64)
        with open(self.artifact, "ab") as file:
            file.write(b"altered")
        with self.assertRaises(evidence.EvidenceError):
            handoff.trusted_artifact(self.artifact, self.artifact_sha)

    def test_missing_recovery_proof_never_authorizes_new_node(self):
        for section, key, value in (
            ("recovery", "status", "running"), ("recovery", "previous_image", self.receipt["image"]),
            ("recovery", "operation_id", NODE), ("operation", "generation", 9),
            ("operation", "image", self.receipt["image"]), ("agent", "ghcr_pull_v1", False),
            ("agent", "image", OLD), ("enrollment", "status", "revoked"),
            ("enrollment", "node_image", OLD),
            ("enrollment", "capabilities", ["node.release.v1"]),
        ):
            with self.subTest(section=section, key=key):
                item = json.loads(raw(self.snapshot))
                item[section][key] = value
                with self.assertRaises(evidence.EvidenceError):
                    self.plan(snapshot=item)

    def test_stale_wss_and_unexpected_sensitive_fields_are_rejected(self):
        for key in ("observed_at", "enrollment"):
            item = json.loads(raw(self.snapshot))
            when = (NOW - timedelta(minutes=3)).isoformat()
            if key == "observed_at":
                item[key] = when
            else:
                item[key]["last_seen_at"] = when
            with self.assertRaises(evidence.EvidenceError):
                self.plan(snapshot=item)
        item = json.loads(raw(self.snapshot))
        item["registry_token"] = "never-in-evidence"
        with self.assertRaises(evidence.EvidenceError):
            self.plan(snapshot=item)

    def test_independent_operator_expected_values_are_required(self):
        for changes in ({"node_uuid": RECOVERY}, {"generation": 7}, {"old_image": self.receipt["image"]},
                        {"recovery_id": NODE}, {"agent_image_id": "sha256:" + "0" * 64},
                        {"source_sha": "0" * 40}, {"new_image": OLD}, {"run_id": 41},
                        {"observation_sha": "f" * 64}):
            with self.subTest(**changes), self.assertRaises(evidence.EvidenceError):
                self.plan(overrides=changes)


if __name__ == "__main__":
    unittest.main()
