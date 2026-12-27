"""Synthetic receipt and DEV Node plan contracts. No network or Docker."""

from __future__ import annotations

import importlib.machinery
import importlib.util
import io
import json
import sys
import tarfile
import tempfile
import unittest
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

import node_release_evidence as evidence

PLAN_SCRIPT = Path(__file__).with_name("check-dev-node-release.py")
LOADER = importlib.machinery.SourceFileLoader("waylane_dev_node_plan_tested", str(PLAN_SCRIPT))
SPEC = importlib.util.spec_from_loader(LOADER.name, LOADER)
assert SPEC is not None
plan = importlib.util.module_from_spec(SPEC)
sys.modules[LOADER.name] = plan
LOADER.exec_module(plan)

NODE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
NODE2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
CHALLENGE = "a" * 32
NOW = datetime(2026, 12, 18, 19, 0, tzinfo=UTC)
SOURCE_SHA = "1" * 40
OLD = evidence.REPOSITORY + "@sha256:" + "2" * 64
NEW = evidence.REPOSITORY + "@sha256:" + "3" * 64


def receipt() -> dict:
    return {"schema": evidence.RECEIPT_SCHEMA, "source_repository": evidence.SOURCE,
            "workflow": evidence.WORKFLOW, "tag": "node-v0.1.1", "source_sha": SOURCE_SHA,
            "image": NEW, "platform": "linux/amd64", "platform_digest": "sha256:" + "4" * 64,
            "config_digest": "sha256:" + "5" * 64, "run_id": 41, "run_attempt": 1}


def snapshot() -> dict:
    return {"schema": plan.DEV_SCHEMA, "environment": plan.DEV_SCOPE, "panel_origin": plan.DEV_ORIGIN,
            "resource": plan.DEV_RESOURCE, "deployment_source": plan.DEV_DEPLOYMENT_SOURCE,
            "challenge": CHALLENGE, "session_transport": plan.AUTHENTICATED_SESSION, "observed_at": NOW.isoformat(),
            "enrollment": {"node_uuid": NODE, "status": "approved", "last_seen_at": NOW.isoformat(), "node_image": OLD,
                           "capabilities": ["node.release.v1", "docker.rootless.inspect"]},
            "operation": {"node_uuid": NODE, "generation": 5, "status": "succeeded", "phase": "completed"}}


def raw(value: dict) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def approved_plan(observation: dict, release: dict, **overrides):
    intent = plan.Intent(plan.DEV_ORIGIN, NODE, CHALLENGE, 5, OLD, SOURCE_SHA,
                         evidence.sha(raw(release)), evidence.sha(raw(observation)))
    return plan.make_plan(replace(intent, **overrides), observation, raw(observation), release, raw(release), NOW)


class PlannerTest(unittest.TestCase):
    def test_new_major_minor_receipts_and_historic_tags(self):
        for tag in ("node-v0.2", "node-v0.10", "node-v1.0", "node-v0.1.0-dev.20261227.2"):
            with self.subTest(tag=tag):
                value = receipt()
                value["tag"] = tag
                self.assertEqual(evidence.validate_release(value)["tag"], tag)
        for tag in ("node-v0.2-dev", "node-v01.2", "agent-v0.2"):
            with self.subTest(tag=tag), self.assertRaises(evidence.EvidenceError):
                value = receipt()
                value["tag"] = tag
                evidence.validate_release(value)

    def test_existing_lifecycle_payload_and_no_mutation(self):
        result = approved_plan(snapshot(), receipt())
        self.assertEqual(result["path"], f"/api/node-registry/nodes/{NODE}/operation")
        self.assertEqual(result["body"], {"action": "update", "expected_generation": 5, "image": NEW})
        self.assertFalse(result["mutation_performed"])
        self.assertEqual(result["readbacks"]["queued"]["generation"], 6)
        self.assertEqual(result["readbacks"]["rollback"]["old_node_pin"], OLD)
        self.assertTrue(result["readbacks"]["success"]["fresh_wss_and_exact_reported_node_image"])

    def test_target_and_review_fences(self):
        for changed in (
            {"origin": "https://waylane.koba.nexus"}, {"node_uuid": NODE2}, {"challenge": "b" * 32},
            {"expected_generation": 4}, {"current_image": NEW}, {"expected_source_sha": "6" * 40},
            {"trusted_receipt_sha256": "7" * 64}, {"trusted_observation_sha256": "8" * 64},
        ):
            with self.subTest(**changed), self.assertRaises(evidence.EvidenceError):
                approved_plan(snapshot(), receipt(), **changed)

    def test_stale_pending_seed_or_other_node_fail_closed(self):
        for field, value in (
            ("last_seen_at", (NOW - timedelta(seconds=91)).isoformat()), ("node_image", "waylane-node-seed:bootstrap"),
            ("node_uuid", NODE2), ("status", "revoked"), ("capabilities", ["node.reconnect.v1"]),
        ):
            item = snapshot()
            item["enrollment"][field] = value
            with self.subTest(field=field), self.assertRaises(evidence.EvidenceError):
                approved_plan(item, receipt())
        item = snapshot()
        item["operation"]["status"] = "running"
        with self.assertRaises(evidence.EvidenceError):
            approved_plan(item, receipt())

    def test_mutable_and_cross_repository_receipts_are_rejected(self):
        for image in (evidence.REPOSITORY + ":latest", "ghcr.io/kobaproduction/blazecore@sha256:" + "e" * 64,
                      "ghcr.io/arthurkoba/waylane-node@sha256:" + "f" * 64):
            data = receipt()
            data["image"] = image
            with self.subTest(image=image), self.assertRaises(evidence.EvidenceError):
                approved_plan(snapshot(), data)

    def test_extra_sensitive_key_never_echoed(self):
        item = snapshot()
        val = "synthetic-browser-credential"
        item["enrollment"]["token"] = val
        with self.assertRaises(evidence.EvidenceError) as err:
            approved_plan(item, receipt())
        self.assertNotIn(val, str(err.exception))


class ManifestTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.index, self.child_file, self.saved_file = (root / name for name in ("index.json", "child.json", "node.tar"))
        self.config = raw({"os": "linux", "architecture": "amd64",
                           "config": {"Labels": {"org.opencontainers.image.revision": SOURCE_SHA},
                                      "User": "1000:1000", "Entrypoint": ["/usr/local/bin/waylane-node"]}})
        self.descriptor = "sha256:" + evidence.sha(self.config)
        self.manifest = raw({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json",
                             "config": {"digest": self.descriptor, "size": len(self.config)}})
        self.child_file.write_bytes(self.manifest)
        self.child_digest = "sha256:" + evidence.sha(self.manifest)
        self.descriptors = [{"mediaType": "application/vnd.oci.image.manifest.v1+json", "digest": self.child_digest,
                             "platform": {"os": "linux", "architecture": "amd64"}}]
        self.data = receipt()
        self.data.pop("platform_digest")
        self.data.pop("config_digest")
        self.save_image(self.manifest, self.config)

    def save_image(self, manifest: bytes, config: bytes, *, duplicate: bool = False):
        child = "blobs/sha256/" + self.child_digest.removeprefix("sha256:")
        blob = "blobs/sha256/" + self.descriptor.removeprefix("sha256:")
        with tarfile.open(self.saved_file, "w") as archive:
            save_member(archive, child, manifest)
            save_member(archive, blob, config)
            if duplicate:
                save_member(archive, "./" + blob, config)

    def current_receipt(self):
        self.index.write_bytes(raw({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json",
                                    "manifests": self.descriptors}))
        self.data["image"] = evidence.REPOSITORY + "@sha256:" + evidence.sha(self.index.read_bytes())
        return evidence.published_release(self.index, self.child_file, self.saved_file, self.data)

    def test_published_leaf_and_actual_image_label_fence(self):
        result = self.current_receipt()
        self.assertEqual(result["platform_digest"], self.child_digest)
        self.assertEqual(result["config_digest"], self.descriptor)
        self.data["source_sha"] = "b" * 40
        with self.assertRaisesRegex(evidence.EvidenceError, "source revision"):
            self.current_receipt()

    def test_saved_raw_child_and_config_are_independently_bound(self):
        self.assertEqual(self.current_receipt()["source_sha"], SOURCE_SHA)
        for manifest, config, duplicate in (
            (self.manifest.replace(b"image.manifest", b"image.otherxxx"), self.config, False),
            (self.manifest, self.config.replace(SOURCE_SHA.encode(), b"b" * 40), False),
            (self.manifest, self.config, True),
        ):
            with self.subTest(duplicate=duplicate, bad_manifest=manifest != self.manifest):
                self.save_image(manifest, config, duplicate=duplicate)
                with self.assertRaises(evidence.EvidenceError):
                    self.current_receipt()

    def test_wrong_platform_or_digest_rejected(self):
        self.descriptors[0]["platform"]["architecture"] = "arm64"
        with self.assertRaises(evidence.EvidenceError):
            self.current_receipt()
        self.descriptors[0]["platform"]["architecture"] = "amd64"
        self.descriptors[0]["digest"] = "sha256:" + "f" * 64
        with self.assertRaises(evidence.EvidenceError):
            self.current_receipt()


def save_member(archive: tarfile.TarFile, name: str, contents: bytes):
    item = tarfile.TarInfo(name)
    item.size = len(contents)
    archive.addfile(item, io.BytesIO(contents))



if __name__ == "__main__":
    unittest.main()
