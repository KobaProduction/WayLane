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
CANONICAL_BASELINE = Path(__file__).with_name("architecture-debt.json")
LAYERS = {"domain", "application", "ports", "adapters"}
OUTER_PACKAGES = {
    "controlpb", "db", "jobs", "middlewares", "models", "nats", "observability", "routers", "templates",
}
COMPOSITION = {
    "app", "app.app_factory", "app.lifecycle", "app.scheduler", "app.version", "app._scheduler_instance",
    "app.scheduler_lifecycle", "app.scheduler_shutdown",
    "app.settings",  # Technical settings read/cache adapter and invalidator.
}
# Framework headers, error envelopes and schema-only declarations are HTTP adapter concerns.
HTTP_ADAPTERS = {
    "app.utils.openapi_contracts", "app.utils.responses",
    "app.subscription.response_policy", "app.subscription.public_url",
}
# Stable DTO adapter used by both the HTTP and CLI entry points. All grant
# decisions live in app.admin_access.domain.grants.
MODEL_ADAPTERS = {"app.operation.permissions"}
# Only these imports used by frozen Alembic revisions may forward through
# obsolete paths. No other code may be added to the historical modules.
ARCHIVED_EXPORTS = {
    # 4e66033a2b9b
    "app.core.xray": ("app.core_runtime.adapters.xray", ("XRayConfig",)),
    # db68f8d3d40b
    "app.utils.system": ("app.credential_material.adapters", ("random_password",)),
    # a1b2c3d4e5f6
    "app.utils.crypto": ("app.core_runtime.adapters.keypair", ("generate_wireguard_keypair", "get_wireguard_public_key")),
}
OUTER_IMPORTS = {
    "app.app_factory", "app.lifecycle", "app.scheduler", "app.scheduler_lifecycle", "app.settings", "app.utils", "config", "role",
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
    pieces = module.split(".")
    if len(pieces) >= 3 and pieces[2] in LAYERS:
        return pieces[2]
    if module in COMPOSITION or module in HTTP_ADAPTERS or module in MODEL_ADAPTERS or module in ARCHIVED_EXPORTS:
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
    return current == "unmigrated" and (is_outer_import(target) or layer(target) == "adapters")


def matches_archived_export(tree: ast.Module, target: str, names: tuple[str, ...]) -> bool:
    body = tree.body
    if ast.get_docstring(tree) is not None:
        body = body[1:]
    expected = ast.parse(f"from {target} import {", ".join(names)}\n__all__ = {list(names)!r}")
    return [ast.dump(node) for node in body] == [ast.dump(node) for node in expected.body]


def audit(app: Path):
    modules = discover(app)
    names = set(modules)
    counts = Counter()
    debt = {}
    for name, unit in modules.items():
        current = layer(name)
        counts[current] += 1
        archive = ARCHIVED_EXPORTS.get(name)
        if current in {"outer", "adapters"} and archive is None:
            continue
        with tokenize.open(unit.path) as source:
            tree = ast.parse(source.read(), filename=str(unit.path))
        if archive is not None:
            if not matches_archived_export(tree, *archive):
                debt[name] = ["<unexpected-archived-export>"]
            continue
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
        if current == "unmigrated" and marker:
            counts[current] -= 1
            counts["package_markers"] += 1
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
    parser.add_argument("--baseline", type=Path, default=CANONICAL_BASELINE)
    parser.add_argument("--inventory", action="store_true", help="print current debt for review; do not write it")
    args = parser.parse_args()
    if not (args.app / "__init__.py").is_file():
        parser.error("expected a backend app package")
    debt, counts = audit(args.app)
    if args.inventory:
        print(json.dumps(debt, indent=2, sort_keys=True))
        return 0
    baseline = json.loads(args.baseline.read_text(encoding="utf-8"))
    if args.baseline.resolve() == CANONICAL_BASELINE.resolve() and baseline:
        parser.error("The canonical dependency baseline must remain empty")
    errors = compare(debt, baseline)
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    print(f"Backend architecture: {sum(counts.values())} modules; layers {dict(sorted(counts.items()))}; "
          f"{len(debt)} tracked modules, {sum(map(len, debt.values()))} baseline edges.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
