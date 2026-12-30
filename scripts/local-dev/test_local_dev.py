"""Standalone local development launcher guards; HTTP checks use `check`."""

import importlib.util
import io
import json
import os
import shutil
import subprocess
import tempfile
import unittest

import timescaledb
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("manage.py")
spec = importlib.util.spec_from_file_location("waylane_agent_local", SCRIPT)
assert spec and spec.loader
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


class LocalLauncherTests(unittest.TestCase):
    def test_isolated_environment_drops_remote_credentials(self) -> None:
        secret_env = {
            "SQLALCHEMY_DATABASE_URL": "postgresql+asyncpg://wrong-target",
            "WAYLANE_DEVICE_WEBHOOK_SECRET": "must-not-inherit",
            "GH_TOKEN": "must-not-inherit",
            "WAYLANE_LOCAL_DEV_STATE": "/tmp/outside-fixture",
        }
        with patch.dict(os.environ, secret_env):
            env = launcher.environment("10.0.38.15")
        for name in secret_env:
            if name != "WAYLANE_LOCAL_DEV_STATE":
                self.assertNotIn(name, env)
        self.assertEqual(env["WAYLANE_LOCAL_DEV_STATE"], str(launcher.STATE))
        self.assertEqual(env["WAYLANE_LOCAL_DEV_HOST"], "10.0.38.15")

    def test_per_worktree_ports_are_strict_and_do_not_change_defaults(self) -> None:
        names = {"WAYLANE_LOCAL_DEV_BACKEND_PORT", "WAYLANE_LOCAL_DEV_FRONTEND_PORT"}
        with patch.dict(os.environ, {k: v for k, v in os.environ.items() if k not in names}, clear=True):
            self.assertEqual(launcher.local_ports(), (8321, 5174))
            with patch.dict(os.environ, {"WAYLANE_LOCAL_DEV_BACKEND_PORT": "8431",
                                         "WAYLANE_LOCAL_DEV_FRONTEND_PORT": "5281"}):
                self.assertEqual(launcher.local_ports(), (8431, 5281))
                with (patch.object(launcher, "BACKEND_PORT", 8431),
                      patch.object(launcher, "FRONTEND_PORT", 5281)):
                    self.assertEqual(launcher.browser_url("10.0.38.15"), "http://10.0.38.15:5281/#/")
                    scoped = launcher.environment("10.0.38.15")
                    self.assertEqual(scoped["WAYLANE_LOCAL_DEV_BACKEND_PORT"], "8431")
                    self.assertEqual(scoped["WAYLANE_LOCAL_DEV_FRONTEND_PORT"], "5281")
            for invalid in ["80", "1023", "65536", "0001", "08431", "8431 ", " 8431", "-1", "abc", "8431/evil"]:
                with (patch.dict(os.environ, {"WAYLANE_LOCAL_DEV_BACKEND_PORT": invalid,
                                          "WAYLANE_LOCAL_DEV_FRONTEND_PORT": "5281"}),
                      self.assertRaises(launcher.LocalError)):
                    launcher.local_ports()
            with (patch.dict(os.environ, {"WAYLANE_LOCAL_DEV_BACKEND_PORT": "5281",
                                      "WAYLANE_LOCAL_DEV_FRONTEND_PORT": "5281"}),
                  self.assertRaises(launcher.LocalError)):
                launcher.local_ports()

    def test_launcher_restricts_process_names(self) -> None:
        for name in ("", "postgres", "../backend"):
            with self.assertRaises(launcher.LocalError):
                launcher.pid_path(name)

    def test_local_application_url_points_to_vite(self) -> None:
        self.assertEqual(
            launcher.browser_url("10.0.38.15"),
            "http://10.0.38.15:5174/#/",
        )

    def test_credentials_read_explicit_local_owner_file(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder)
            (state / "timescaledb").mkdir()
            fixture = {"username": "waylane_local_admin", "password": "synthetic-only-testing"}
            previous = state / "owner-credentials.json"
            previous.write_text("unrelated previous owner", encoding="utf-8")
            credentials = state / "timescaledb" / "owner-credentials.json"
            with patch.object(launcher, "STATE", state), self.assertRaises(launcher.LocalError):
                launcher.credentials()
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
                credentials.symlink_to(state / "timescaledb")
                with self.assertRaises(launcher.LocalError):
                    launcher.credentials()

    def test_project_identity_and_database_ports_are_scoped_to_checkout(self):
        with patch.object(timescaledb.subprocess, "check_output", return_value="C:/dev/first/scripts/local-dev"):
            with patch.object(timescaledb, "HERE", Path("/mnt/c/dev/first/scripts/local-dev")):
                self.assertEqual(timescaledb._project(), "waylane-local-timescaledb")
            with patch.object(timescaledb, "HERE", Path("/dev/second/scripts/local-dev")):
                other = timescaledb._project()
                self.assertNotEqual(other, "waylane-local-timescaledb")
            with patch.object(timescaledb, "HERE", Path("/dev/third/scripts/local-dev")):
                self.assertNotEqual(timescaledb._project(), other)
        with (patch.object(timescaledb, "_compose", return_value="127.0.0.1:49152") as compose,
              patch.object(timescaledb, "_password", return_value="fixture")):
            self.assertIn("@127.0.0.1:49152/", timescaledb.local_dsn())
            compose.assert_called_once_with("port", "pgbouncer", "6432", capture=True)
            timescaledb.local_dsn(direct=True)
            compose.assert_called_with("port", "database", "5432", capture=True)
            for unsafe in ("0.0.0.0:55432", "127.0.0.1:80", "127.0.0.1:65536"):
                compose.return_value = unsafe
                with self.assertRaises(RuntimeError):
                    timescaledb.local_dsn()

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
            state = root / ".runtime/local-dev"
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
                    (backend / ".venv/bin/uvicorn").touch()
                elif cwd == frontend:
                    (frontend / "node_modules/.bin").mkdir(parents=True)
                    (frontend / "node_modules/.bin/vite").touch()

            with (patch.object(launcher, "ROOT", root), patch.object(launcher, "STATE", state),
                  patch.object(launcher, "LOGS", state / "logs"),
                  patch.object(launcher, "BACKEND", backend), patch.object(launcher, "FRONTEND", frontend),
                  patch.object(launcher, "ci_bun_binary", return_value="/fake/bun"),
                  patch.object(launcher.shutil, "which", side_effect=lambda name: "/fake/" + name),
                  patch.object(launcher.subprocess, "run", side_effect=fake_install),
                  redirect_stdout(io.StringIO())):
                launcher.prepared()
                launcher.prepared()  # repeat does not reinstall or change state
            self.assertEqual(called, [
                (["/fake/uv", "sync", "--frozen"], backend),
                (["/fake/bun", "install", "--frozen-lockfile"], frontend),
            ])

    def test_bun_version_matches_ci_and_fails_closed(self) -> None:
        from subprocess import CompletedProcess

        binary = shutil.which("bun")
        self.assertIsNotNone(binary)
        with (patch.object(launcher, "STATE", Path("/nonexistent-waylane-ci-bun")),
              patch.object(launcher.shutil, "which", return_value=binary),
              patch.object(launcher.subprocess, "run", return_value=CompletedProcess(
                  [binary, "--version"], 0, stdout="1.4.0\n")),
              self.assertRaises(launcher.LocalError)):
            launcher.ci_bun_binary()
        with (patch.object(launcher, "STATE", Path("/nonexistent-waylane-ci-bun")),
              patch.object(launcher.shutil, "which", return_value=binary),
              patch.object(launcher.subprocess, "run", return_value=CompletedProcess(
                  [binary, "--version"], 0, stdout="1.4.4\n"))):
            self.assertEqual(launcher.ci_bun_binary(), binary)

    def test_local_wrappers_use_selected_ports_without_external_proxy(self) -> None:
        backend = SCRIPT.with_name("start-backend.sh").read_text()
        frontend = SCRIPT.with_name("start-frontend.sh").read_text()
        vite = (SCRIPT.parents[2] / "services/frontend/vite.config.mts").read_text()
        self.assertIn('BACKEND_PORT="${WAYLANE_LOCAL_DEV_BACKEND_PORT:-8321}"', backend)
        self.assertIn('--port "$BACKEND_PORT"', backend)
        self.assertIn('BACKEND_PORT="${WAYLANE_LOCAL_DEV_BACKEND_PORT:-8321}"', frontend)
        self.assertIn('FRONTEND_PORT="${WAYLANE_LOCAL_DEV_FRONTEND_PORT:-5174}"', frontend)
        self.assertIn('http://127.0.0.1:${BACKEND_PORT}', frontend)
        self.assertIn('--port "$FRONTEND_PORT"', frontend)
        self.assertIn('proxy: localBackend ?', vite)
        self.assertIn('127\\.0\\.0\\.1', vite)
        self.assertNotIn('WAYLANE_LOCAL_DEV_API ===', vite)

    def test_backend_starts_with_full_application_lifespan(self) -> None:
        wrapper = SCRIPT.with_name("start-backend.sh").read_text()
        self.assertIn("--lifespan on", wrapper)
        self.assertIn("ROLE=all-in-one", wrapper)
        self.assertIn("TESTING=false", wrapper)
        self.assertIn("DOCS=true", wrapper)
        self.assertIn("NATS_ENABLED=false", wrapper)
        self.assertNotIn("--lifespan off", wrapper)
        self.assertIn("scripts/local-dev/bootstrap.py", wrapper)

    def test_openapi_cold_start_allows_schema_generation(self) -> None:
        source = SCRIPT.read_text()
        self.assertIn('backend + "/openapi.json", 200, json_type=True, timeout=12', source)

    def test_seed_uses_one_private_timescale_database_and_local_owner(self) -> None:
        source = SCRIPT.with_name("bootstrap.py").read_text()
        self.assertIn('RUNTIME = ROOT / ".runtime/local-dev"', source)
        self.assertIn('DATABASE = RUNTIME / "timescaledb"', source)
        self.assertIn('username = "waylane_local_admin"', source)
        self.assertIn('"WAYLANE_LOCAL_DEV_BOOTSTRAP"', source)
        self.assertIn("Local Development Owner", source)

    def test_direct_frontend_refuses_wildcard_bind(self) -> None:
        script = SCRIPT.with_name("start-frontend.sh")
        result = subprocess.run(
            ["bash", str(script)], check=False, cwd=launcher.ROOT,
            env={**os.environ, "WAYLANE_LOCAL_DEV_HOST": "0.0.0.0"},
            text=True, capture_output=True, timeout=8,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("private IPv4", result.stderr)


if __name__ == "__main__":
    unittest.main()
