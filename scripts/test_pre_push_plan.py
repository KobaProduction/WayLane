"""Contract tests for the real Git input to pre-push, using a local tiny repo."""
from pathlib import Path
import tempfile
import unittest

from pre_push_plan import exact_checkout, git, included, push_plan, workflow_push_paths

ROOT = Path(__file__).resolve().parents[1]
EMPTY = "0" * 40


class PlannerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="waylane-hook-test-")
        self.addCleanup(directory.cleanup)
        self.repo = Path(directory.name)
        git(self.repo, "init", "-b", "main")
        git(self.repo, "config", "user.email", "synthetic@example.invalid")
        git(self.repo, "config", "user.name", "Synthetic")
        workflows = self.repo / ".github" / "workflows"
        workflows.mkdir(parents=True)
        for name in ("backend", "frontend", "node", "compose"):
            (workflows / f"{name}.yml").write_bytes((ROOT / workflows.relative_to(self.repo) / f"{name}.yml").read_bytes())
        self.base = self.commit("README.md", "main")

    def commit(self, path, body):
        file = self.repo / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(body, encoding="utf-8")
        git(self.repo, "add", ".")
        git(self.repo, "commit", "-m", "Synthetic input")
        return git(self.repo, "rev-parse", "HEAD").stdout.decode().strip()

    def test_contract_only_non_head_push_uses_exact_committed_tree(self):
        git(self.repo, "checkout", "-b", "candidate")
        changed = "shared/contracts/blazecore-private-socks.json"
        head = self.commit(changed, "{}")
        git(self.repo, "checkout", "main")
        (self.repo / "README.md").write_text("preserve dirty work", encoding="utf-8")
        update = f"refs/heads/candidate {head} refs/heads/main {self.base}"
        self.assertEqual(push_plan(self.repo, [update]), {head: {"backend", "node"}})
        with exact_checkout(self.repo, head) as checkout:
            self.assertNotEqual(checkout, self.repo)
            self.assertEqual((checkout / changed).read_text(), "{}")
        self.assertEqual((self.repo / "README.md").read_text(), "preserve dirty work")

    def test_union_delete_unknown_base(self):
        head = self.commit("services/agent/verify.sh", "")
        deleted = f"(delete) {EMPTY} refs/heads/old {self.base}"
        refs = [deleted, f"HEAD {head} refs/heads/sandbox {self.base}"]
        self.assertEqual(push_plan(self.repo, refs), {head: {"agent", "node"}})
        refs.append(f"HEAD {head} refs/heads/new {EMPTY}")
        self.assertEqual(push_plan(self.repo, refs), {head: {"backend", "frontend", "compose", "agent", "node"}})

    def test_infrastructure_path_exclusion_uses_workflow_order(self):
        source = (ROOT / ".github/workflows/node.yml").read_text()
        paths = workflow_push_paths(source)
        self.assertTrue(included("deploy/node/discovery/docker-compose.coolify.yaml", paths))
        self.assertTrue(included("deploy/node/manifest.yaml", paths))
        self.assertFalse(included("services/node/docs/user-guide.md", paths))


if __name__ == "__main__":
    unittest.main()
