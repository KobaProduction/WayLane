"""Pure local launcher guards; runtime HTTP/Playwright checks run via `check`."""

import importlib.util
import os
import subprocess
import unittest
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
