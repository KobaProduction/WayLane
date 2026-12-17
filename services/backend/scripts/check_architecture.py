"""Check WayLane's inward-only dependency rule without importing application code.

Run from any directory with Python 3.14. --inventory prints deterministic
diagnostics; it never edits or expands the reviewed baseline.
"""

from __future__ import annotations

import argparse
import ast
import json
import sys
import tokenize
from collections import Counter
from dataclasses import dataclass
from importlib.util import resolve_name
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
LAYERS = {"domain", "application", "ports", "adapters"}
OUTER_PACKAGES = {
    "controlpb", "db", "jobs", "middlewares", "models", "nats", "observability", "routers", "templates",
}
COMPOSITION = {
    "app", "app.app_factory", "app.lifecycle", "app.scheduler", "app.version", "app._scheduler_instance",
    "app.scheduler_shutdown",
}
# Framework headers, error envelopes and schema-only declarations are HTTP adapter concerns.
HTTP_ADAPTERS = {"app.utils.openapi_contracts", "app.utils.responses"}
# Thin compatibility entry points may assemble a *specific* adapter without
# becoming blanket exclusions for ORM/framework imports.
WIRING_EDGES = {
    ("app.node_blazecore_access", "app.db.subscription_reconcile"),
    ("app.node_traffic_reporting", "app.db.subscription_reconcile"),
    ("app.node_subscription_desired", "app.db.xray_desired"),
    ("app.subscription_delivery", "app.subscription.adapters.reconcile_intents"),
    ("app.operation.core", "app.core_mutation.adapters"),
    ("app.subscription.device_webhook", "app.device_webhook_delivery.adapters"),
    ("app.operation.client_template", "app.client_template_management.adapters"),
    ("app.operation.acme", "app.acme_issuance.adapters"),
    ("app.core_configs_catalog.preset_bindings", "app.composable_presets.adapters"),
    ("app.operation.hwid", "app.subscription.adapters.admin_devices"),
    ("app.operation.subscription_template", "app.subscription.adapters.template_lifecycle"),
    ("app.operation.subscription_management", "app.subscription.adapters.single_lifecycle"),
    ("app.operation.system", "app.system_monitoring.adapters"),
    ("app.operation.subscription_management", "app.subscription.adapters.recorded_usage_reset"),
    ("app.operation.core", "app.core_deletion.adapters"),
    ("app.operation.subscription", "app.subscription.adapters.native_delivery"),
    ("app.operation.subscription", "app.subscription.adapters.device_admission"),
    ("app.operation.core", "app.core_wireguard_deployment.adapters"),
    ("app.operation.core", "app.host_catalog.adapters"),
    ("app.operation.admin_sync", "app.admin_access.adapters.disconnect"),
    ("app.operation", "app.subscription.adapters.public_access"),
    ("app.subscription_delivery", "app.subscription.adapters.node_delivery"),
    ("app.operation.subscription", "app.subscription.adapters.render_config"),
    ("app.subscription.sub_update_buffer", "app.subscription_update_history.adapters"),
    ("app.operation.host", "app.host_catalog.adapters"),
    ("app.operation.group", "app.group_catalog.adapters"),
    ("app.node_binary_control", "app.node_core_results.adapters"),
    ("app.node_binary_control", "app.xray_resources.adapters"),
    ("app.operation.subscription_management", "app.subscription.adapters.modify_account"),
    ("app.operation.settings", "app.settings_management.adapters"),
    ("app.operation.admin", "app.admin_access.adapters.managed_subscriptions"),
    ("app.operation.admin", "app.admin_access.adapters.accounts"),
    ("app.operation.admin", "app.admin_access.adapters.account_queries"),
    ("app.core_configs_catalog.apply_plan", "app.blazecore_apply.adapters"),
    ("app.operation.subscription_template", "app.subscription.adapters.template_batch"),
    ("app.operation.subscription_management", "app.subscription.adapters.limit_messages"),
    ("app.operation.admin_role", "app.admin_access.adapters.roles"),
    ("app.operation.api_key", "app.admin_access.adapters.keys"),
    ("app.operation.subscription_management", "app.subscription.adapters.bulk_status"),
    ("app.operation.subscription_management", "app.subscription.adapters.selected_accounts"),
    ("app.operation.subscription_management", "app.subscription.adapters.create_account"),
}
OUTER_IMPORTS = {
    "app.app_factory", "app.lifecycle", "app.scheduler", "app.settings", "app.utils", "config", "role",
    *(f"app.{name}" for name in OUTER_PACKAGES),
}


@dataclass(frozen=True)
class Module:
    name: str
    path: Path
    package: str


def discover(app: Path) -> dict[str, Module]:
    modules = {}
    for path in sorted(app.rglob("*.py")):
        parts = ("app", *path.relative_to(app).with_suffix("").parts)
        init = parts[-1] == "__init__"
        name = ".".join(parts[:-1] if init else parts)
        modules[name] = Module(name, path, name if init else name.rpartition(".")[0])
    return modules


def layer(module: str) -> str:
    # This current-main editor rule is pure; audit it as domain without
    # relocating the stable helper or widening any legacy allowlist.
    if module == "app.core_configs_catalog.editor_controls":
        return "domain"
    pieces = module.split(".")
    if len(pieces) >= 3 and pieces[2] in LAYERS:
        return pieces[2]
    if module in COMPOSITION or module in HTTP_ADAPTERS:
        return "outer"
    if len(pieces) > 1 and pieces[1] in OUTER_PACKAGES:
        return "outer"
    return "unmigrated"


def resolved_from(node: ast.ImportFrom, unit: Module, modules: set[str]):
    try:
        base = resolve_name("." * node.level + (node.module or ""), unit.package)
    except ImportError:
        yield "<invalid-relative>"
        return
    for alias in node.names:
        child = f"{base}.{alias.name}"
        yield child if child in modules else base


def static_imports(tree: ast.AST, unit: Module, modules: set[str]):
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            yield from (alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            yield from resolved_from(node, unit, modules)


def dynamic_imports(tree: ast.AST):
    """Dynamic import indirection is not an allowed inner-layer dependency."""
    for node in ast.walk(tree):
        if (isinstance(node, ast.ImportFrom) and node.module in {"builtins", "importlib"}
                and any(alias.name in {"__import__", "import_module"} for alias in node.names)):
            yield "<dynamic-import>"
        if isinstance(node, ast.Call) and (
            isinstance(node.func, ast.Name) and node.func.id == "__import__"
            or isinstance(node.func, ast.Attribute) and node.func.attr in {"import_module", "__import__"}
        ):
            yield "<dynamic-import>"


def is_outer_import(target: str) -> bool:
    root = target.partition(".")[0]
    if root not in {"app", *sys.stdlib_module_names}:
        return True
    return any(target == part or target.startswith(part + ".") for part in OUTER_IMPORTS)


def forbidden(source: str, target: str) -> bool:
    current = layer(source)
    if current in {"domain", "application", "ports"}:
        if target.partition(".")[0] in sys.stdlib_module_names:
            return False
        same_context = source.split(".")[:2] == target.split(".")[:2]
        allowed = {"domain": {"domain"}, "ports": {"domain", "ports"},
                   "application": {"domain", "application", "ports"}}[current]
        return not same_context or layer(target) not in allowed
    return (current == "unmigrated" and (source, target) not in WIRING_EDGES
            and (is_outer_import(target) or layer(target) == "adapters"))


def audit(app: Path):
    modules = discover(app)
    names = set(modules)
    counts = Counter()
    debt = {}
    for name, unit in modules.items():
        current = layer(name)
        counts[current] += 1
        if current in {"outer", "adapters"}:
            continue
        with tokenize.open(unit.path) as source:
            tree = ast.parse(source.read(), filename=str(unit.path))
        targets = set(static_imports(tree, unit, names))
        if current in {"domain", "application", "ports"}:
            targets.update(dynamic_imports(tree))
        edges = sorted(target for target in targets if forbidden(name, target))
        # Package markers may contain a docstring and no dependencies. Register
        # any executable unclassified module, even when it imports only stdlib.
        marker = unit.path.name == "__init__.py" and all(
            isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)
            and isinstance(n.value.value, str) for n in tree.body
        )
        if edges or (current == "unmigrated" and not marker):
            debt[name] = edges
    return debt, counts


def entries(debt: dict[str, list[str]]) -> set[tuple[str, str]]:
    return {(source, target) for source, targets in debt.items() for target in ["", *targets]}


def compare(current: dict[str, list[str]], baseline: dict[str, list[str]]) -> list[str]:
    actual, recorded = entries(current), entries(baseline)
    return [f"{label}: {source}" + (f" -> {target}" if target else "")
            for label, difference in (("NEW", actual - recorded), ("STALE", recorded - actual))
            for source, target in sorted(difference)]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, default=BACKEND / "app")
    parser.add_argument("--baseline", type=Path, default=Path(__file__).with_name("architecture-debt.json"))
    parser.add_argument("--inventory", action="store_true", help="print current debt for review; do not write it")
    args = parser.parse_args()
    if not (args.app / "__init__.py").is_file():
        parser.error("expected a backend app package")
    debt, counts = audit(args.app)
    if args.inventory:
        print(json.dumps(debt, indent=2, sort_keys=True))
        return 0
    baseline = json.loads(args.baseline.read_text(encoding="utf-8"))
    errors = compare(debt, baseline)
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    print(f"Backend architecture: {sum(counts.values())} modules; layers {dict(sorted(counts.items()))}; "
          f"{len(debt)} tracked modules, {sum(map(len, debt.values()))} baseline edges.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
