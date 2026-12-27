"""Offline CI tag-selection tests: new major.minor and historic tag coexistence."""
from __future__ import annotations

import importlib.machinery
import importlib.util
from pathlib import Path
import unittest

script = Path(__file__).with_name("next-node-version.py")
loader = importlib.machinery.SourceFileLoader("waylane_node_version", str(script))
spec = importlib.util.spec_from_loader(loader.name, loader)
assert spec is not None
version = importlib.util.module_from_spec(spec)
loader.exec_module(version)

SOURCE = "a" * 40
PREVIOUS = "b" * 40


def ref(tag: str, sha: str = PREVIOUS) -> str:
    return sha + " refs/tags/" + tag


class NodeVersionTest(unittest.TestCase):
    def test_workflow_auto_releases_only_from_main(self):
        workflow = (Path(__file__).parents[3] / ".github/workflows/node-release.yml").read_text()
        self.assertIn("branches: [main]", workflow)
        self.assertIn("cancel-in-progress: false", workflow)
        self.assertIn("deploy/node/scripts/next-node-version.py", workflow)
        self.assertIn("Tag verified and published Node source", workflow)
        self.assertNotIn("    tags:\n      - 'node-v*'", workflow)

    def test_existing_historic_01_becomes_02(self):
        tags = [ref("node-v0.1.0-dev.20261227.1"), ref("node-v0.1.0-dev.20261227.2")]
        self.assertEqual(version.select_version(0, tags, SOURCE), ("node-v0.2", False))

    def test_pushes_increment_minor_without_dates(self):
        tags = [ref("node-v0.1.0-dev.20261227.2"), ref("node-v0.2")]
        self.assertEqual(version.select_version(0, tags, SOURCE), ("node-v0.3", False))
        self.assertEqual(version.select_version(0, [*tags, ref("node-v0.9")], SOURCE), ("node-v0.10", False))

    def test_same_commit_is_idempotent(self):
        tags = [ref("node-v0.1.0-dev.20261227.2"), ref("node-v0.2", SOURCE)]
        self.assertEqual(version.select_version(0, tags, SOURCE), ("node-v0.2", True))

    def test_new_major_starts_at_zero_and_is_independent(self):
        self.assertEqual(version.select_version(1, [ref("node-v0.99")], SOURCE), ("node-v1.0", False))
        self.assertEqual(version.select_version(1, [ref("node-v1.0"), ref("node-v1.1")], SOURCE),
                         ("node-v1.2", False))

    def test_unrelated_and_invalid_refs_do_not_affect_counter(self):
        refs = [ref("agent-v0.90"), ref("node-v0.02"), ref("node-v0.0.0-preview"), "invalid line",
                ref("node-v1.20"), ref("node-v0.1.0-dev.20261227.2")]
        self.assertEqual(version.select_version(0, refs, SOURCE), ("node-v0.2", False))

    def test_rejects_noncanonical_source_or_major(self):
        for major, sha in [(-1, SOURCE), (1000, SOURCE), (0, "missing"), (0, "a" * 39)]:
            with self.subTest(major=major, sha=sha), self.assertRaises(ValueError):
                version.select_version(major, [], sha)


if __name__ == "__main__":
    unittest.main()
