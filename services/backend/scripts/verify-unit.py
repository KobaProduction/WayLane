"""Run the reviewed, offline Backend unit subset; full integration stays in CI."""

import os
import sys
from collections import Counter
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
# Whole, synchronous modules reviewed for in-memory logic only. Keep the exact
# counts (including parametrizations) in sync when intentionally changing this set.
COLLECTION = {
    "tests/test_admin_limit_policy.py": 4,
    "tests/test_api_key_crypto.py": 2,
    "tests/test_awg_control_ports.py": 2,
    "tests/test_blazecore_confirmed_grant.py": 7,
    "tests/test_blazecore_document_compat.py": 3,
    "tests/test_blazecore_usage_policy.py": 12,
    "tests/test_checked_apply_ownership.py": 5,
    "tests/test_checked_receipt_main_compat.py": 15,
    "tests/test_composable_preset_domain.py": 8,
    "tests/test_core_catalog_assignment_eligibility.py": 9,
    "tests/test_core_preset_material_policy.py": 3,
    "tests/test_node_classic_naming_policy.py": 4,
    "tests/test_notification_capacity_policy.py": 3,
    "tests/test_reporting_period_domain.py": 5,
    "tests/test_subscription_account_edits.py": 2,
    "tests/test_subscription_feed_statistics.py": 2,
    "tests/test_subscription_format_boundaries.py": 3,
    "tests/test_subscription_head_policy_clean.py": 3,
    "tests/test_wireguard_pool_usage.py": 7,
}


def deny_service_io(event: str, _args: tuple) -> None:
    if event.startswith(("socket.", "sqlite3.connect")) or event in {"subprocess.Popen", "os.system"}:
        raise AssertionError(f"Backend fast units may not open sockets, databases, or subprocesses ({event})")


class UnitSelection:
    passed = 0

    def pytest_collection_finish(self, session: pytest.Session) -> None:
        found = Counter(item.path.relative_to(BACKEND).as_posix() for item in session.items)
        if found != COLLECTION:
            raise pytest.UsageError(f"Backend fast-unit collection changed: expected {COLLECTION}, got {dict(found)}")

    def pytest_runtest_logreport(self, report: pytest.TestReport) -> None:
        if report.when == "call" and report.passed and not isinstance(report, pytest.SubtestReport):
            self.passed += 1


def main() -> int:
    os.chdir(BACKEND)
    sys.path.insert(0, str(BACKEND))
    for key in ("PYTEST_ADDOPTS", "PYTEST_PLUGINS"):
        os.environ.pop(key, None)
    sys.addaudithook(deny_service_io)
    expected = sum(COLLECTION.values())
    print(f"Backend fast units: {expected} offline cases; integration and PostgreSQL are separate CI checks.", flush=True)
    selection = UnitSelection()
    args = [
        "-c", "scripts/pytest-unit.ini", "-q", "--strict-config", "--strict-markers",
        "--disable-plugin-autoload", "--noconftest", "-p", "no:cacheprovider",
    ]
    result = pytest.main([*args, *COLLECTION], plugins=[selection])
    if result == pytest.ExitCode.OK and selection.passed != expected:
        print(f"Backend fast units expected {expected} passes, got {selection.passed}.", file=sys.stderr)
        return pytest.ExitCode.TESTS_FAILED
    return result


if __name__ == "__main__":
    raise SystemExit(main())
