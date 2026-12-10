"""Pure local launcher guards; runtime HTTP/Playwright checks run via `check`."""

import importlib.util
import io
import json
import os
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("agent-local.py")
spec = importlib.util.spec_from_file_location("waylane_agent_local", SCRIPT)
assert spec and spec.loader
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


class LocalLauncherTests(unittest.TestCase):
    def test_isolated_environment_drops_remote_credentials(self) -> None:
        secret_env = {
            "SQLALCHEMY_DATABASE_URL": "postgresql+asyncpg://wrong-target",
            "WAYLANE_CORE_AUTHORIZATION_URL": "https://external.invalid",
            "WAYLANE_DEVICE_WEBHOOK_SECRET": "must-not-inherit",
            "GH_TOKEN": "must-not-inherit",
            "WAYLANE_UI_REVIEW_RUNTIME_DIR": "/tmp/outside-fixture",
        }
        with patch.dict(os.environ, secret_env):
            env = launcher.environment("10.0.38.15")
        for name in secret_env:
            if name != "WAYLANE_UI_REVIEW_RUNTIME_DIR":
                self.assertNotIn(name, env)
        self.assertEqual(env["WAYLANE_UI_REVIEW_RUNTIME_DIR"], str(launcher.STATE))
        self.assertEqual(env["WAYLANE_UI_REVIEW_HOST"], "10.0.38.15")

    def test_launcher_restricts_process_names(self) -> None:
        for name in ("", "postgres", "../backend"):
            with self.assertRaises(launcher.LocalError):
                launcher.pid_path(name)

    def test_local_editor_url_points_to_vite(self) -> None:
        self.assertEqual(
            launcher.browser_url("10.0.38.15"),
            "http://10.0.38.15:5174/#/nodes/cores",
        )

    def test_credentials_read_explicit_local_owner_file(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder)
            (state / "waylane-ui-review.sqlite3").touch()
            fixture = {"username": "ui_review_owner", "password": "synthetic-only-testing"}
            credentials = state / "owner-credentials.json"
            credentials.write_text(json.dumps(fixture), encoding="utf-8")
            credentials.chmod(0o600)
            with patch.object(launcher, "STATE", state):
                output = io.StringIO()
                with redirect_stdout(output):
                    launcher.credentials()
                self.assertEqual(json.loads(output.getvalue()), fixture)
                credentials.chmod(0o644)
                with self.assertRaises(launcher.LocalError):
                    launcher.credentials()
                credentials.chmod(0o600)
                credentials.unlink()
                credentials.symlink_to(state / "waylane-ui-review.sqlite3")
                with self.assertRaises(launcher.LocalError):
                    launcher.credentials()

    def test_missing_local_fixture_has_no_default_password_fallback(self) -> None:
        with (tempfile.TemporaryDirectory() as folder,
              patch.object(launcher, "STATE", Path(folder)),
              self.assertRaises(launcher.LocalError)):
            launcher.credentials()

    def test_setup_installs_only_missing_locked_dependencies(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            backend = root / "services/backend"
            frontend = root / "services/frontend"
            state = root / ".runtime/agent-local"
            (root / ".git").mkdir()
            (backend / "app/db").mkdir(parents=True)
            frontend.mkdir(parents=True)
            (backend / "app/db/models.py").touch()
            (backend / "uv.lock").touch()
            (frontend / "vite.config.mts").touch()
            (frontend / "bun.lock").touch()
            called = []

            def fake_install(cmd, *, cwd, env, check):
                self.assertTrue(check)
                self.assertNotIn("WAYLANE_DEVICE_WEBHOOK_SECRET", env)
                called.append((cmd, cwd))
                if cwd == backend:
                    (backend / ".venv/bin").mkdir(parents=True)
                    (backend / ".venv/bin/python").touch()
                elif cwd == frontend:
                    (frontend / "node_modules/.bin").mkdir(parents=True)
                    (frontend / "node_modules/.bin/vite").touch()

            with (patch.object(launcher, "ROOT", root), patch.object(launcher, "STATE", state),
                  patch.object(launcher, "LOGS", state / "logs"),
                  patch.object(launcher, "BACKEND", backend), patch.object(launcher, "FRONTEND", frontend),
                  patch.object(launcher.shutil, "which", side_effect=lambda name: "/fake/" + name),
                  patch.object(launcher.subprocess, "run", side_effect=fake_install),
                  redirect_stdout(io.StringIO())):
                launcher.prepared()
                launcher.prepared()  # repeat does not reinstall or change state
            self.assertEqual(called, [
                (["/fake/uv", "sync", "--frozen"], backend),
                (["/fake/bun", "install", "--frozen-lockfile"], frontend),
            ])

    def test_direct_frontend_refuses_wildcard_bind(self) -> None:
        script = SCRIPT.with_name("start-frontend.sh")
        result = subprocess.run(
            ["bash", str(script)], check=False, cwd=launcher.ROOT,
            env={**os.environ, "WAYLANE_UI_REVIEW_HOST": "0.0.0.0"},
            text=True, capture_output=True, timeout=8,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("private IPv4", result.stderr)


if __name__ == "__main__":
    unittest.main()
