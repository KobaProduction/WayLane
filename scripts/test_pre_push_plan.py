"""Contract tests for the real Git input to pre-push, using a local tiny repo."""
from contextlib import nullcontext
from pathlib import Path
import sys
import tempfile
import unittest

from unittest.mock import patch

from pre_push_plan import (
    MAIN_CI_ORIGIN, exact_checkout, git, included, main_ci_push_plan, push_plan, verify_tree,
    windows_main_ci_plan, workflow_push_paths,
)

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

    def commit(self, path, body, message="Synthetic input"):
        file = self.repo / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(body, encoding="utf-8")
        git(self.repo, "add", ".")
        git(self.repo, "commit", "-m", message)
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

    def main_ci_update(self, target, ref="refs/heads/main", old=None):
        return f"HEAD {target} {ref} {self.base if old is None else old}"

    def windows_ci(self, updates, *, platform="win32", remote="origin", url=MAIN_CI_ORIGIN, observed=None):
        with patch("pre_push_plan.sys.platform", platform), patch(
            "pre_push_plan.remote_main", return_value=self.base if observed is None else observed,
        ), patch("pre_push_plan.canonical_remote"):
            return windows_main_ci_plan(self.repo, updates, remote, url)

    def test_windows_main_explicitly_defers_only_node_and_agent(self):
        self.commit("services/backend/a.py", "")
        self.commit("services/frontend/a.ts", "")
        head = self.commit("services/node/a.go", "")
        head = self.commit("scripts/pre_push_plan.py", "# Preserve all-owner policy selection")
        row = self.main_ci_update(head)
        self.assertEqual(push_plan(self.repo, [row]), {head: {"backend", "frontend", "compose", "agent", "node"}})
        self.assertEqual(self.windows_ci([row]), {head: {"backend", "frontend", "compose"}})

    def test_windows_main_accepts_only_existing_regular_deployment_readme_edits_with_go_change(self):
        self.commit("deploy/node/README.md", "# Deploy docs")
        self.base = self.commit("services/agent/README.md", "# Agent docs")
        self.commit("deploy/node/README.md", "# Updated deploy docs")
        docs = self.commit("services/agent/README.md", "# Updated Agent docs")
        with self.assertRaisesRegex(ValueError, "Node Go change"):
            self.windows_ci([self.main_ci_update(docs)])
        head = self.commit("services/node/a.go", "")
        row = self.main_ci_update(head)
        default = push_plan(self.repo, [row])[head]
        self.assertTrue({"agent", "node"} <= default)
        self.assertEqual(self.windows_ci([row]), {head: default - {"agent", "node"}})

    def test_windows_main_rejects_new_or_executable_deployment_readmes(self):
        self.base = self.commit("deploy/node/README.md", "# Existing")
        self.commit("services/node/a.go", "")
        head = self.commit("services/agent/README.md", "# New")
        with self.assertRaisesRegex(ValueError, "rollout"):
            self.windows_ci([self.main_ci_update(head)])
        git(self.repo, "reset", "--hard", "HEAD^")
        git(self.repo, "update-index", "--chmod=+x", "deploy/node/README.md")
        git(self.repo, "commit", "-m", "Change existing README to executable")
        mode = git(self.repo, "rev-parse", "HEAD").stdout.decode().strip()
        with self.assertRaisesRegex(ValueError, "rollout"):
            self.windows_ci([self.main_ci_update(mode)])

    def test_windows_main_rejects_protected_runtime_rename_even_into_allowlisted_readme(self):
        self.commit("deploy/node/README.md", "# Existing")
        self.base = self.commit("deploy/node/runtime.yml", "{}")
        self.commit("services/node/a.go", "")
        git(self.repo, "rm", "deploy/node/README.md")
        git(self.repo, "commit", "-m", "Delete existing README")
        deleted = git(self.repo, "rev-parse", "HEAD").stdout.decode().strip()
        with self.assertRaisesRegex(ValueError, "rollout"):
            self.windows_ci([self.main_ci_update(deleted)])
        git(self.repo, "mv", "deploy/node/runtime.yml", "deploy/node/README.md")
        git(self.repo, "commit", "-m", "Move protected runtime to README")
        renamed = git(self.repo, "rev-parse", "HEAD").stdout.decode().strip()
        with self.assertRaisesRegex(ValueError, "rollout"):
            self.windows_ci([self.main_ci_update(renamed)])

    def test_windows_main_rejects_other_routes_and_stale_base(self):
        head = self.commit("services/node/a.go", "")
        row = self.main_ci_update(head)
        for kwargs in ({"platform": "linux"}, {"remote": "mirror"},
                       {"url": "https://github.com/example/other.git"}, {"observed": "a" * 40}):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                self.windows_ci([row], **kwargs)
        for updates in ([row, row], [self.main_ci_update(head, ref="refs/heads/ci/test")],
                        [self.main_ci_update(head, ref="refs/tags/node-v0")],
                        [self.main_ci_update(head, old=EMPTY)]):
            with self.subTest(updates=updates), self.assertRaises(ValueError):
                self.windows_ci(updates)

    def test_windows_main_rejects_missing_go_scope_or_changed_ci(self):
        docs = self.commit("services/node/docs/example.md", "notes")
        with self.assertRaisesRegex(ValueError, "Node Go change"):
            self.windows_ci([self.main_ci_update(docs)])
        self.commit("services/node/a.go", "")
        file = ".github/workflows/node.yml"
        changed = (self.repo / file).read_text().replace("ubuntu-latest", "windows-latest")
        head = self.commit(file, changed)
        with self.assertRaisesRegex(ValueError, "workflow"):
            self.windows_ci([self.main_ci_update(head)])

    def test_normal_main_moves_only_stock_duplicates_to_ci(self):
        git(self.repo, "remote", "add", "origin", MAIN_CI_ORIGIN)
        for file in ("services/backend/a.py", "services/frontend/a.ts", "services/node/main.go",
                     "services/agent/main.go", "docker-compose.yaml"):
            head = self.commit(file, "")
        row = self.main_ci_update(head)
        self.assertEqual(push_plan(self.repo, [row]), {head: {"backend", "frontend", "node", "agent", "compose"}})
        with patch("pre_push_plan.remote_main", side_effect=AssertionError("Unexpected network request")):
            self.assertEqual(main_ci_push_plan(self.repo, [row], "origin", MAIN_CI_ORIGIN),
                             ({head: {"compose"}}, {"backend", "frontend", "node", "agent"}))

    def test_normal_non_main_or_untrusted_origin_preserves_stock_checks(self):
        git(self.repo, "remote", "add", "origin", MAIN_CI_ORIGIN)
        head = self.commit("services/node/a.go", "")
        main = self.main_ci_update(head)
        for rows, remote, url in (
            ([main], "origin", "https://github.com/example/mirror.git"),
            ([main], "other", MAIN_CI_ORIGIN),
            ([self.main_ci_update(head, ref="refs/heads/development")], "origin", MAIN_CI_ORIGIN),
            ([self.main_ci_update(head, old=EMPTY)], "origin", MAIN_CI_ORIGIN),
            ([self.main_ci_update(head, ref="refs/tags/node-v1")], "origin", MAIN_CI_ORIGIN),
            ([main, main], "origin", MAIN_CI_ORIGIN),
        ):
            with self.subTest(rows=rows, remote=remote, url=url):
                self.assertEqual(main_ci_push_plan(self.repo, rows, remote, url),
                                 (push_plan(self.repo, rows), set()))

    def test_normal_main_does_not_rely_on_skipped_ci_or_changed_gate(self):
        git(self.repo, "remote", "add", "origin", MAIN_CI_ORIGIN)
        for path, message in (("services/node/a.go", "Synthetic [skip ci]"),
                              ("services/backend/scripts/verify.sh", "Synthetic gate"),
                              (".github/workflows/node.yml", "Synthetic workflow")):
            old = git(self.repo, "rev-parse", "HEAD").stdout.decode().strip()
            body = (self.repo / path).read_text() + "\n" if path.endswith(".yml") else ""
            head = self.commit(path, body, message)
            row = self.main_ci_update(head, old=old)
            with self.subTest(path=path):
                self.assertEqual(main_ci_push_plan(self.repo, [row], "origin", MAIN_CI_ORIGIN),
                                 (push_plan(self.repo, [row]), set()))

    def test_normal_main_retains_the_check_when_stock_command_is_missing(self):
        git(self.repo, "remote", "add", "origin", MAIN_CI_ORIGIN)
        workflow = ".github/workflows/frontend.yml"
        body = (self.repo / workflow).read_text().replace("      - run: ./scripts/verify.sh", "      - run: ./other.sh")
        old = self.commit(workflow, body)
        self.commit("services/backend/a.py", "")
        head = self.commit("services/frontend/a.ts", "")
        row = self.main_ci_update(head, old=old)
        self.assertEqual(main_ci_push_plan(self.repo, [row], "origin", MAIN_CI_ORIGIN),
                         ({head: {"frontend"}}, {"backend"}))

    def test_tooling_only_uses_local_units_and_policy_test_with_exact_ci_owners(self):
        git(self.repo, "remote", "add", "origin", MAIN_CI_ORIGIN)
        self.commit("services/backend/scripts/verify-unit.py", "# backend units")
        self.commit("services/frontend/scripts/verify-fast.sh", "# frontend units")
        head = self.commit(".githooks/pre-push", "# default portable unit hook")
        row = self.main_ci_update(head)
        self.assertEqual(main_ci_push_plan(self.repo, [row], "origin", MAIN_CI_ORIGIN),
                         ({head: {"push-policy"}}, {"backend", "frontend"}))
        head = self.commit("services/agent/verify.sh", "# protected runtime gate")
        row = self.main_ci_update(head)
        self.assertEqual(main_ci_push_plan(self.repo, [row], "origin", MAIN_CI_ORIGIN),
                         (push_plan(self.repo, [row]), set()))

    def test_tooling_accepts_only_browser_fixtures_invoked_by_unchanged_frontend_ci(self):
        git(self.repo, "remote", "add", "origin", MAIN_CI_ORIGIN)
        self.commit(".githooks/pre-push", "# normal unit hook")
        invoked = self.commit("services/frontend/tests/template-draft-ux.mjs", "// current browser contract")
        row = self.main_ci_update(invoked)
        self.assertEqual(main_ci_push_plan(self.repo, [row], "origin", MAIN_CI_ORIGIN),
                         ({invoked: {"push-policy"}}, {"backend", "frontend"}))
        uninvoked = self.commit("services/frontend/tests/other-fixture.mjs", "// not in CI")
        row = self.main_ci_update(uninvoked)
        self.assertEqual(main_ci_push_plan(self.repo, [row], "origin", MAIN_CI_ORIGIN),
                         (push_plan(self.repo, [row]), set()))

    def test_local_runner_runs_affected_units_and_layout_but_no_linux_build(self):
        with patch("pre_push_plan.exact_checkout", return_value=nullcontext(self.repo)), patch(
            "pre_push_plan.subprocess.run",
        ) as invoke:
            verify_tree(self.repo, self.base, {"push-policy"}, "git-bash", {"frontend", "node", "agent"})
        commands = [call.args[0] for call in invoke.call_args_list]
        self.assertEqual(commands, [
            [sys.executable, "scripts/test_pre_push_plan.py"],
            ["git-bash", "-c", "./scripts/verify-fast.sh"],
            [sys.executable, "scripts/verify-layout.py"],
        ])

    def test_infrastructure_path_exclusion_uses_workflow_order(self):
        source = (ROOT / ".github/workflows/node.yml").read_text()
        paths = workflow_push_paths(source)
        self.assertTrue(included("deploy/node/discovery/docker-compose.coolify.yaml", paths))
        self.assertTrue(included("deploy/node/manifest.yaml", paths))
        self.assertFalse(included("services/node/docs/user-guide.md", paths))


if __name__ == "__main__":
    unittest.main()
