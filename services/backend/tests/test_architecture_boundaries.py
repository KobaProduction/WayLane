"""Run with stdlib unittest (also collected by pytest). No DB or package installs required."""
from __future__ import annotations

import importlib.util
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
SCRIPT = BACKEND / "scripts" / "check_architecture.py"
spec = importlib.util.spec_from_file_location("waylane_architecture_check", SCRIPT)
check = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = check
spec.loader.exec_module(check)


class ArchitectureTests(unittest.TestCase):
    def audit(self, source, tree=None, *, include_counts=False):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp) / "app"
            files = {"__init__.py": "", "demo/domain.py": "class Entity: pass",
                     "demo/application.py": "", "demo/adapters.py": "", **(tree or {}),
                     **source}
            for name, body in files.items():
                target = directory / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(textwrap.dedent(body), encoding="utf-8")
            debt, counts = check.audit(directory)
            return (debt, counts) if include_counts else debt

    def test_frozen_migration_import_allows_only_the_exact_forwarder(self):
        forwarder = 'from app.core_runtime.adapters.xray import XRayConfig\n__all__ = ["XRayConfig"]'
        self.assertEqual(self.audit({"core/xray.py": forwarder}), {})
        self.assertEqual(
            self.audit({"core/xray.py": forwarder + "\nimport sqlalchemy"}),
            {"app.core.xray": ["<unexpected-archived-export>"]},
        )

    def test_allowed_inward_edges_and_external_adapter(self):
        debt = self.audit({"demo/application.py": "from .domain import Entity",
                           "demo/ports.py": "from typing import Protocol\nfrom uuid import UUID",
                           "demo/adapters.py": "import fastapi; from .application import Service"})
        self.assertEqual(debt, {})

    def test_http_adapters_do_not_exempt_other_utils_or_allow_inner_imports(self):
        debt = self.audit({
            "utils/responses.py": "from fastapi import Response",
            "utils/openapi_contracts.py": "from fastapi import FastAPI",
            "utils/unrelated.py": "from fastapi import Response",
            "demo/application.py": (
                "from app.utils.responses import prevent_credential_caching\n"
                "from app.utils.openapi_contracts import document_core_service_keys"
            ),
        })
        self.assertEqual(debt, {
            "app.demo.application": ["app.utils.openapi_contracts", "app.utils.responses"],
            "app.utils.unrelated": ["fastapi"],
        })

    def test_real_migrated_modules_import_without_any_site_packages(self):
        modules = check.discover(BACKEND / "app")
        import json
        baseline = json.loads(SCRIPT.with_name("architecture-debt.json").read_text(encoding="utf-8"))
        clean = sorted(n for n in modules if check.layer(n) in {"domain", "application", "ports"} and n not in baseline)
        self.assertIn("app.composable_presets.domain", clean)
        code = ("import importlib,sys; [importlib.import_module(n) for n in sys.argv[1:]]; "
                "assert {'fastapi','sqlalchemy','apscheduler','app.db','app.app_factory','app._scheduler_instance'}"
                ".isdisjoint(sys.modules)")
        subprocess.run([sys.executable, "-S", "-c", code, *clean], cwd=BACKEND, check=True)

    def test_ports_cannot_depend_on_use_case_implementations(self):
        debt = self.audit({"demo/ports.py": "from .application import Service"})
        self.assertEqual(debt["app.demo.ports"], ["app.demo.application"])

    def test_legacy_modules_cannot_bypass_adapter_placement(self):
        debt = self.audit({"old/task.py": "from app.demo.adapters import Client"})
        self.assertEqual(debt["app.old.task"], ["app.demo.adapters"])

    def test_domain_rejects_application_framework_and_conditional_dependencies(self):
        debt = self.audit({"demo/domain.py": """
            from typing import TYPE_CHECKING
            if TYPE_CHECKING:
                from . import application
            def handle():
                from sqlalchemy.ext.asyncio import AsyncSession
        """})
        self.assertEqual(debt["app.demo.domain"], ["app.demo.application", "sqlalchemy.ext.asyncio"])

    def test_application_rejects_sibling_adapter_and_cross_context(self):
        debt = self.audit({"demo/application.py":
                           "from . import adapters\nfrom app.other.domain import X\nimport config"})
        self.assertEqual(debt["app.demo.application"], ["app.demo.adapters", "app.other.domain", "config"])

    def test_stdlib_importlib_cannot_hide_dynamic_dependency(self):
        debt = self.audit({"demo/application.py":
                           "from importlib import import_module as load\nload('fastapi')"})
        self.assertEqual(debt["app.demo.application"], ["<dynamic-import>"])

    def test_unclassified_file_cannot_bypass_inner_gate(self):
        debt = self.audit({"demo/new_helpers.py": "import sqlalchemy"})
        self.assertEqual(debt, {"app.demo.new_helpers": ["sqlalchemy"]})

    def test_empty_new_context_marker_is_not_architecture_debt(self):
        debt, counts = self.audit({"demo/__init__.py": '"""Package documentation."""'}, include_counts=True)
        self.assertEqual(debt, {})
        self.assertEqual(counts["package_markers"], 1)
        self.assertEqual(counts["unmigrated"], 0)

    def test_ratchet_rejects_new_and_stale_edges_independently(self):
        recorded = {"app.operation.demo": ["app.db", "fastapi"]}
        actual = {"app.operation.demo": ["app.db", "sqlalchemy"]}
        self.assertEqual(check.compare(actual, recorded), [
            "NEW: app.operation.demo -> sqlalchemy", "STALE: app.operation.demo -> fastapi",
        ])

    def test_inner_import_does_not_initialize_orm_http_or_scheduler(self):
        code = """
            import sys
            from app.composable_presets.domain import parse_reference
            assert parse_reference('ordinary-string') is None
            forbidden = {'fastapi','sqlalchemy','apscheduler','app.app_factory','app._scheduler_instance'}
            assert forbidden.isdisjoint(sys.modules), forbidden.intersection(sys.modules)
        """
        # -S removes third-party packages, catching accidental framework imports
        # rather than depending on which packages happen to be installed in CI.
        subprocess.run([sys.executable, "-S", "-c", textwrap.dedent(code)], cwd=BACKEND, check=True)

    def test_deferred_public_exports_preserve_names_and_scheduler_identity(self):
        code = """
            import sys
            from importlib import import_module
            from types import ModuleType
            import app
            scheduler_impl = ModuleType("app._scheduler_instance")
            scheduler_impl.scheduler = object()
            factory_impl = ModuleType("app.app_factory")
            factory_impl.create_app = lambda: None
            sys.modules[scheduler_impl.__name__] = scheduler_impl
            sys.modules[factory_impl.__name__] = factory_impl
            if sys.argv[1] == "submodule-first":
                from app.scheduler import scheduler as first
            else:
                from app import scheduler as first
            from app import scheduler as public, create_app, lifespan, on_shutdown, on_startup, __version__
            from app.scheduler import scheduler as nested
            assert public is nested is first is scheduler_impl.scheduler
            assert create_app is factory_impl.create_app
            assert on_startup is import_module("app.lifecycle").on_startup
            assert on_shutdown is import_module("app.lifecycle").on_shutdown
            assert lifespan is import_module("app.lifecycle").lifespan
            assert __version__ == import_module("app.version").__version__
            assert set(app.__all__) == {"scheduler","create_app","lifespan","on_shutdown","on_startup","__version__"}
        """
        for order in ["public-first", "submodule-first"]:
            with self.subTest(order=order):
                subprocess.run([sys.executable, "-S", "-c", textwrap.dedent(code), order], cwd=BACKEND, check=True)


if __name__ == "__main__":
    unittest.main()
