"""Contract tests for the lint gate; no database or application config needed."""

from __future__ import annotations

import os
import subprocess
import sys
import unittest
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from textwrap import dedent
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from check_function_quality import (
    BACKEND,
    LEGACY_MANIFEST,
    PUBLISHED_MANIFEST,
    archived_migrations,
    historical_migrations,
    measure,
    published_migrations,
    read_limits,
    verify_archived_files,
)
from check_ruff_regressions import lint as lint_ruff, lint_git_modes
from lint import changed_files, changed_python, index, staged, write_snapshot


def measure_one(source: str):
    return measure(dedent(source), "example.py")[0]


class FunctionQualityTests(unittest.TestCase):
    def setUp(self):
        self.limits = read_limits(BACKEND)

    def test_project_thresholds(self):
        self.assertEqual((self.limits.complexity, self.limits.body_lines), (15, 20))

    def test_limit_at_twenty_body_lines(self):
        def example(lines: int):
            return 'def f():\n    """Docstring.\n\n    More documentation.\n    """\n' + (
                "    # explanation\n\n    pass\n" * lines
            )

        self.assertEqual(measure_one(example(20)).body_lines, 20)
        self.assertFalse(measure_one(example(20)).exceeds_limit(self.limits))
        self.assertTrue(measure_one(example(21)).exceeds_limit(self.limits))

    def test_exclude_signature_but_count_executable_continuation(self):
        result = measure_one("""
            @decorator(
                arbitrary_option,
            )
            async def touch(
                a,
                b,
            ):
                return (
                    a
                    + b
                )
        """)
        self.assertEqual(result.body_lines, 4)

    def test_inline_docstring_does_not_hide_statement(self):
        self.assertEqual(measure_one('def touch(): "doc"; return "x"').body_lines, 1)
        self.assertEqual(measure_one('def touch(): "doc"').body_lines, 0)
        self.assertEqual(measure_one('def touch(): ("doc" "word")\n').body_lines, 0)

    def test_same_control_count_but_nested_is_cognitively_harder(self):
        flat = "def f(x):\n" + "    if x: pass\n" * 5
        nested = "def f(x):\n" + "".join("    " * i + "if x:\n" for i in range(1, 6)) + "                        pass\n"
        self.assertEqual(measure_one(flat).complexity, 5)
        self.assertEqual(measure_one(nested).complexity, 15)
        self.assertFalse(measure_one(nested).exceeds_limit(self.limits))
        self.assertEqual(measure_one(nested + "    if x: pass\n").complexity, 16)
        self.assertTrue(measure_one(nested + "    if x: pass\n").exceeds_limit(self.limits))

    def test_boolean_sequences_and_recursion(self):
        result = measure_one("""
            def f(a, b, c, d):
                if a and b and c or d:
                    return f(a, b, c, d)
                return a
        """)
        self.assertEqual(result.complexity, 4)

    def test_lambda_and_local_async_definition_are_measured(self):
        found = {
            item.function: item
            for item in measure(
                dedent("""
            def outer():
                async def inner():
                    if state:
                        return 1
                    return 0
                return lambda a: a if a else 0
        """),
                "example.py",
            )
        }
        self.assertEqual(found["inner"].complexity, 1)
        self.assertEqual(found["<lambda>"].complexity, 1)
        self.assertEqual(found["<lambda>"].body_lines, 1)

    def test_unicode_inline_offsets(self):
        found = measure('hello = "é"; f = lambda count: (count if count else 0)\n', "sample.py")
        self.assertEqual(found[0].complexity, 1)
        self.assertEqual(found[0].body_lines, 1)


class StagedLintTests(unittest.TestCase):
    def setUp(self):
        names = subprocess.run(
            ["git", "rev-parse", "--local-env-vars"], check=True, capture_output=True, text=True,
        ).stdout.splitlines()
        local_vars = set(names)
        test_environment = {key: value for key, value in os.environ.items() if key not in local_vars}
        # Fixture Git commands must not inherit the caller's repository or index.
        self.enterContext(patch.dict(os.environ, test_environment, clear=True))

    def test_ruff_handles_more_paths_than_the_windows_command_line_limit(self):
        with TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            self.write_config(root)
            subdirectory = "app/" + "a" * 85 + " with spaces"
            (root / subdirectory).mkdir()
            paths = [f"{subdirectory}/number_{number:03d}.py" for number in range(360)]
            for path in paths:
                (root / path).write_text("value = 1\n", encoding="utf-8")
            (root / paths[-1]).write_text("value = undefined_staged_name\n", encoding="utf-8")
            (root / "app/not_selected.py").write_text("value = undefined_unstaged_name\n", encoding="utf-8")
            self.assertGreater(len(subprocess.list2cmdline(paths)), 32_767)

            errors = StringIO()
            with patch("check_ruff_regressions.subprocess.run", wraps=subprocess.run) as run, redirect_stderr(errors):
                self.assertEqual(lint_ruff(root, paths), 1)
            commands = [call.args[0] for call in run.call_args_list]
            self.assertGreater(len(commands), 1)
            self.assertEqual([path for command in commands for path in command[command.index("--") + 1 :]], paths)
            self.assertTrue(all(len(subprocess.list2cmdline(command)) < 32_767 for command in commands))
            self.assertIn(f"NEW {paths[-1]}: F821", errors.getvalue())
            self.assertNotIn("not_selected.py", errors.getvalue())

    def test_reads_index_not_fixed_worktree_content(self):
        with TemporaryDirectory() as repo_dir, TemporaryDirectory() as snapshot_dir:
            repo, snapshot = Path(repo_dir), Path(snapshot_dir).resolve()
            self.git(repo, "init", "-q")
            prefix = repo / "services/backend"
            relative = "app/new.py"
            self.write_config(prefix)
            source = prefix / relative
            source.write_bytes(b"def job():\n" + b"    pass\n" * 21)
            self.git(repo, "add", ".")
            source.write_bytes(b"def job():\n    return 0\n")
            entries = index(repo)
            paths = changed_python(entries, changed_files(repo))
            self.assertEqual(paths, [relative])
            write_snapshot(repo, snapshot, paths, entries)
            self.assertEqual(measure_one(source.read_text()).body_lines, 1)
            self.assertEqual(measure_one((snapshot / relative).read_text()).body_lines, 21)
            self.assertEqual(staged(repo), 1)
            self.git(repo, "add", ".")
            self.assertEqual(staged(repo), 0)

    def test_staged_ruff_resolves_relative_imports_using_indexed_package_markers_only(self):
        with TemporaryDirectory() as repo_dir, TemporaryDirectory() as snapshot_dir:
            repo, snapshot = Path(repo_dir), Path(snapshot_dir).resolve()
            self.git(repo, "init", "-q")
            prefix = repo / "services/backend"
            self.write_config(prefix)
            markers = ("app/__init__.py", "app/routers/__init__.py")
            unrelated = "app/sibling/__init__.py"
            for name in (*markers, unrelated):
                marker = prefix / name
                marker.parent.mkdir(parents=True, exist_ok=True)
                marker.write_bytes(b"# indexed package marker\n")
            self.git(repo, "add", "--", "services/backend")
            self.commit_fixture(repo)

            relative = "app/routers/changed.py"
            (prefix / relative).write_bytes(
                b"from .authentication import require_permission\n\n\n"
                b"def read(permission=require_permission('cores', 'read')):\n    return permission\n"
            )
            (prefix / markers[1]).write_bytes(b"# unstaged package marker\n")
            self.git(repo, "add", "--", "services/backend/" + relative)
            entries = index(repo)
            paths = changed_python(entries, changed_files(repo))
            self.assertEqual(paths, [relative])
            write_snapshot(repo, snapshot, paths, entries)
            for name in markers:
                self.assertEqual((snapshot / name).read_bytes(), b"# indexed package marker\n")
            self.assertFalse((snapshot / unrelated).exists())
            self.assertEqual(staged(repo), 0)

    def test_staged_ruff_resolves_indexed_root_imports_without_expanding_targets(self):
        with TemporaryDirectory() as repo_dir:
            repo = Path(repo_dir)
            self.git(repo, "init", "-q")
            prefix = repo / "services/backend"
            self.write_config(prefix)
            config = prefix / "config.py"
            config.write_bytes(b"settings = 1\n")
            dashboard = prefix / "dashboard/__init__.py"
            dashboard.parent.mkdir()
            dashboard.write_bytes(b"view = 2\n")
            self.git(repo, "add", ".")
            self.commit_fixture(repo)
            config.write_text("unselected_name = missing\n", encoding="utf-8")
            dashboard.write_bytes(b"unselected_package = missing\n")
            target = prefix / "app/check.py"
            target.write_text(
                "from app.example import value\nfrom config import settings\n"
                "from dashboard import view\n\nresult = (value, settings, view)\n",
                encoding="utf-8",
            )
            self.git(repo, "add", target.relative_to(repo).as_posix())
            snapshot = repo / "snapshot"
            write_snapshot(repo, snapshot, ["app/check.py"], index(repo))
            self.assertEqual((snapshot / "config.py").read_bytes(), b"settings = 1\n")
            self.assertEqual((snapshot / "dashboard/__init__.py").read_bytes(), b"view = 2\n")
            self.assertEqual(staged(repo), 0)

    def test_mode_only_staged_changes_check_both_executable_rules(self):
        cases = (
            (b"#!/usr/bin/env python3\nvalue = 1\n", "+x", "-x", "EXE001"),
            (b'text = """Example:\n#!/usr/bin/env python3\n"""\n', "-x", "+x", "EXE002"),
        )
        for content, valid_mode, invalid_mode, rule in cases:
            with self.subTest(rule=rule), TemporaryDirectory() as repo_dir:
                repo = Path(repo_dir)
                self.git(repo, "init", "-q")
                prefix = repo / "services/backend"
                self.write_config(prefix)
                name = "app/portable_script.py"
                source, tracked = prefix / name, "services/backend/" + name
                source.write_bytes(content)
                self.git(repo, "add", ".")
                self.git(repo, "update-index", f"--chmod={valid_mode}", tracked)
                self.commit_fixture(repo)
                original = index(repo)[name]
                self.git(repo, "update-index", f"--chmod={invalid_mode}", tracked)
                changed = index(repo)[name]
                self.assertEqual(changed_files(repo), [name])
                self.assertNotEqual(original[0], changed[0])
                self.assertEqual(original[1], changed[1])
                source.chmod(int(original[0][-3:], 8))
                errors = StringIO()
                with redirect_stderr(errors):
                    self.assertEqual(staged(repo), 1)
                self.assertIn(f"Git mode {name}: {rule}", errors.getvalue())

                # Supply valid staged content and mode while leaving conflicting
                # bytes and permissions in the worktree.
                source.write_bytes(content + b"\n")
                self.git(repo, "add", "--", tracked)
                self.git(repo, "update-index", f"--chmod={valid_mode}", tracked)
                self.assertEqual(changed_files(repo), [name])
                source.write_bytes(b"value = 1\n" if valid_mode == "+x" else b"#!/usr/bin/env python3\n")
                source.chmod(int(changed[0][-3:], 8))
                self.assertEqual(staged(repo), 0)

    def test_full_worktree_modes_use_ruff_scope_and_git_authority(self):
        with TemporaryDirectory() as repo_dir:
            repo = Path(repo_dir)
            self.git(repo, "init", "-q")
            prefix = repo / "services/backend"
            self.write_config(prefix)
            tracked = "app/check.py"
            excluded = prefix / "app/db/migrations/versions/not_linted.py"
            excluded.parent.mkdir(parents=True)
            excluded.write_bytes(b"#!/usr/bin/env python3\n")
            path = prefix / tracked
            path.write_bytes(b"value = 1\n")
            self.git(repo, "add", ".")
            self.git(repo, "update-index", "--chmod=-x", "services/backend/" + tracked)
            self.git(repo, "update-index", "--chmod=-x", excluded.relative_to(repo).as_posix())
            modes = {name: mode for name, (mode, _) in index(repo).items()}
            self.assertEqual(lint_git_modes(prefix.resolve(), None, modes), 0)

            path.write_bytes(b"#!/usr/bin/env python3\nvalue = 1\n")
            path.chmod(0o755)
            errors = StringIO()
            with redirect_stderr(errors):
                self.assertEqual(lint_git_modes(prefix.resolve(), None, modes), 1)
            self.assertIn(f"Git mode {tracked}: EXE001", errors.getvalue())
            self.assertNotIn("not_linted.py", errors.getvalue())

    @classmethod
    def commit_fixture(cls, repo: Path):
        cls.git(repo, "-c", "user.name=Lint Fixture", "-c", "user.email=lint@example.invalid",
                "-c", "commit.gpgsign=false", "commit", "-qm", "Initial lint fixture")

    def test_cognitive_limit_blocks_small_staged_function(self):
        with TemporaryDirectory() as repo_dir:
            repo = Path(repo_dir)
            self.git(repo, "init", "-q")
            prefix = repo / "services/backend"
            self.write_config(prefix)
            source = prefix / "app/nested.py"
            source.write_text(
                dedent("""
                def score(x):
                    if x > 0:
                        if x > 1:
                            if x > 2:
                                if x > 3:
                                    if x > 4:
                                        return x
                    if x < 0:
                        return 0
                    return 1
            """),
                encoding="utf-8",
            )
            self.git(repo, "add", ".")
            self.assertEqual(staged(repo), 1)

    def test_staged_snapshot_cannot_reclassify_active_code_as_historical(self):
        with TemporaryDirectory() as repo_dir:
            repo = Path(repo_dir)
            self.git(repo, "init", "-q")
            prefix = repo / "services/backend"
            self.write_config(prefix)
            manifest = prefix / LEGACY_MANIFEST
            self.assertEqual(len(historical_migrations(manifest.read_bytes())), 160)
            manifest.write_text('{"some_active_migration.py": "unreviewed"}', encoding="utf-8")
            self.git(repo, "add", ".")
            with self.assertRaisesRegex(ValueError, "Frozen upstream migration manifest changed"):
                staged(repo)

    def test_published_archive_cannot_reclassify_new_revisions(self):
        manifest = BACKEND / PUBLISHED_MANIFEST
        content = manifest.read_bytes()
        paths = published_migrations(content)
        self.assertEqual(len(paths), 42)
        self.assertFalse(any("d67e4cbf903a" in path for path in paths))
        with self.assertRaisesRegex(ValueError, "Frozen published WayLane migration manifest changed"):
            published_migrations(content.replace(b"839607b50a8d1e285fc079e9ec044beec25dd596", b"unpublished"))

    def test_published_history_is_exact_in_full_gate_and_protected_at_commit(self):
        verify_archived_files(BACKEND, archived_migrations(BACKEND))
        with TemporaryDirectory() as repo_dir:
            repo = Path(repo_dir)
            self.git(repo, "init", "-q")
            prefix = repo / "services/backend"
            self.write_config(prefix)
            protected = next(iter(published_migrations((BACKEND / PUBLISHED_MANIFEST).read_bytes())))
            poisoned = prefix / protected
            poisoned.parent.mkdir(parents=True, exist_ok=True)
            poisoned.write_text("pass", encoding="utf-8")
            self.git(repo, "add", ".")
            with self.assertRaisesRegex(ValueError, "Staged revision history is immutable"):
                staged(repo)
            with self.assertRaisesRegex(ValueError, "migration differs from its frozen Git blob"):
                verify_archived_files(prefix, {protected: archived_migrations(BACKEND)[protected]})

    def test_unpublished_revision_still_uses_function_size_gate(self):
        with TemporaryDirectory() as repo_dir:
            repo = Path(repo_dir)
            self.git(repo, "init", "-q")
            prefix = repo / "services/backend"
            self.write_config(prefix)
            revision = prefix / "app/db/migrations/versions/0123456789ab_unpublished.py"
            revision.parent.mkdir(parents=True, exist_ok=True)
            revision.write_text("def upgrade():\n" + "    pass\n" * 21, encoding="utf-8")
            self.git(repo, "add", ".")
            self.assertEqual(staged(repo), 1)

    @staticmethod
    def write_config(prefix: Path) -> None:
        files = {
            "pyproject.toml": (BACKEND / "pyproject.toml").read_text(encoding="utf-8"),
            "scripts/ruff-baseline.json": '{"findings": []}',
            LEGACY_MANIFEST: (BACKEND / LEGACY_MANIFEST).read_text(encoding="utf-8"),
            PUBLISHED_MANIFEST: (BACKEND / PUBLISHED_MANIFEST).read_text(encoding="utf-8"),
        }
        for name, content in files.items():
            config = prefix / name
            config.parent.mkdir(parents=True, exist_ok=True)
            config.write_text(content, encoding="utf-8")

    @staticmethod
    def git(repo: Path, *args: str) -> None:
        subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True)


if __name__ == "__main__":
    unittest.main()
