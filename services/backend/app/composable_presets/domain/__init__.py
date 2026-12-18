"""Pure, bounded JSON-AST composition for protected reusable configuration blocks."""

import json
import re
from collections.abc import Callable
from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

MAX_BYTES = 100_000
MAX_DEPTH = 12
MAX_ELEMENTS = 2_500
MAX_REFERENCES = 64
_REF = re.compile(
    r"%preset:(?P<kind>block|tls):(?P<id>[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})"
    r"(?:@(?P<revision>[1-9][0-9]{0,8}))?"
    r"(?::(?P<field>[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*){0,7}))?%",
    re.ASCII,
)


class CompositionError(ValueError):
    """The composable document is malformed, incompatible or unsafe to expand."""


class PresetConflict(CompositionError):
    """Saved preset revision changed or a dependency is still referenced."""


@dataclass(frozen=True)
class BlockDraft:
    name: str
    engine: str
    kind: str
    document: object = field(repr=False)


@dataclass(frozen=True)
class StoredBlock:
    metadata: dict
    sealed: str = field(repr=False)


def tls_pair_document(preset_id: str) -> dict[str, str]:
    """Reference existing typed TLS data without copying it."""
    return {
        "cert": f"%preset:tls:{preset_id}:certificate%",
        "key": f"%preset:tls:{preset_id}:private_key%",
    }


@dataclass(frozen=True)
class PresetReference:
    kind: str
    identifier: str
    revision: int | None
    field: tuple[str, ...]

    def resource(self) -> tuple[str, str]:
        return self.kind, self.identifier


def parse_reference(value: str) -> PresetReference | None:
    match = _REF.fullmatch(value)
    if not match:
        if "%preset:" in value or "%{preset:" in value:
            raise CompositionError("Preset references must occupy one complete JSON string value")
        return None
    identifier = str(UUID(match["id"]))
    if identifier != match["id"] or UUID(identifier).version != 4:
        raise CompositionError("Preset reference must use a canonical UUIDv4")
    return PresetReference(
        kind=match["kind"], identifier=identifier,
        revision=int(match["revision"]) if match["revision"] else None,
        field=tuple(match["field"].split(".")) if match["field"] else (),
    )


def _json_size(value: Any, invalid: str, *, compact: bool = False) -> int:
    separators = (",", ":") if compact else None
    try:
        return len(json.dumps(value, ensure_ascii=False, allow_nan=False, separators=separators).encode("utf-8"))
    except (TypeError, ValueError, OverflowError) as exc:
        raise CompositionError(invalid) from exc


def _check_object_keys(item: dict) -> None:
    if any(not isinstance(key, str) or key.startswith("$preset") for key in item):
        raise CompositionError("Invalid or reserved block key")
    if "$merge" not in item and "$concat" not in item:
        return
    if len(item) != 1:
        raise CompositionError("Composition directive cannot be mixed with native fields")
    children = next(iter(item.values()))
    if not isinstance(children, list) or not 1 <= len(children) <= 16:
        raise CompositionError("Composition directive needs 1-16 operands")


@dataclass
class _DocumentBudget:
    exceeded: str
    used: int = 0

    def visit(self, depth: int) -> None:
        self.used += 1
        if self.used > MAX_ELEMENTS or depth > MAX_DEPTH:
            raise CompositionError(self.exceeded)


class _ReferenceInspection:
    def __init__(self) -> None:
        self.budget = _DocumentBudget("Block nesting or element count exceeds the limit")
        self.references: list[PresetReference] = []

    def visit(self, item: Any, depth: int) -> None:
        self.budget.visit(depth)
        if isinstance(item, str):
            if ref := parse_reference(item):
                self.references.append(ref)
        elif isinstance(item, list):
            for child in item:
                self.visit(child, depth + 1)
        elif isinstance(item, dict):
            _check_object_keys(item)
            for child in item.values():
                self.visit(child, depth + 1)


def inspect_document(value: Any) -> list[PresetReference]:
    """Reject malformed references and unbounded structures before encryption."""
    if _json_size(value, "Block must be a finite JSON document", compact=True) > MAX_BYTES:
        raise CompositionError("Block exceeds the maximum document size")
    inspection = _ReferenceInspection()
    inspection.visit(value, 0)
    if len(inspection.references) > MAX_REFERENCES:
        raise CompositionError("Block has too many preset references")
    return inspection.references


def merge_documents(base: dict, patch: dict) -> dict:
    """Deep merge objects in declared order; later scalar/array values replace earlier."""
    combined = deepcopy(base)
    for key, value in patch.items():
        if key in combined and isinstance(combined[key], dict) and isinstance(value, dict):
            combined[key] = merge_documents(combined[key], value)
        else:
            combined[key] = deepcopy(value)
    return combined


def _select_field(source: Any, names: tuple[str, ...]) -> Any:
    selected = source
    for name in names:
        if not isinstance(selected, dict) or name not in selected:
            raise CompositionError("Referenced preset field is unavailable")
        selected = selected[name]
    return selected


class _DocumentExpansion:
    def __init__(self, fetch: Callable[[PresetReference], tuple[Any, int]]) -> None:
        self.fetch = fetch
        self.path: set[tuple[str, str]] = set()
        self.budget = _DocumentBudget("Expanded document exceeds recursion or element limits")

    def resolve(self, item: Any, depth: int) -> Any:
        self.budget.visit(depth)
        if isinstance(item, str):
            ref = parse_reference(item)
            return item if ref is None else self.resolve_reference(ref, depth)
        if isinstance(item, list):
            return [self.resolve(child, depth + 1) for child in item]
        if isinstance(item, dict):
            return self.resolve_object(item, depth)
        return item

    def resolve_reference(self, ref: PresetReference, depth: int) -> Any:
        key = ref.resource()
        if key in self.path:
            raise CompositionError("Cyclic preset dependency")
        self.path.add(key)
        try:
            source, revision = self.fetch(ref)
            if ref.revision is not None and ref.revision != revision:
                raise CompositionError("Pinned preset revision is stale")
            # A referenced block may itself contain nested composition directives.
            selected = self.resolve(source, depth + 1)
            return _select_field(selected, ref.field)
        finally:
            self.path.remove(key)

    def resolve_object(self, item: dict, depth: int) -> Any:
        if len(item) == 1 and "$merge" in item:
            return self.merge_operands(item["$merge"], depth)
        if len(item) == 1 and "$concat" in item:
            return self.concat_operands(item["$concat"], depth)
        return {key: self.resolve(child, depth + 1) for key, child in item.items()}

    def merge_operands(self, children: list, depth: int) -> dict:
        result: dict = {}
        for child in children:
            part = self.resolve(child, depth + 1)
            if not isinstance(part, dict):
                raise CompositionError("Merge operands must resolve to objects")
            result = merge_documents(result, part)
        return result

    def concat_operands(self, children: list, depth: int) -> list:
        result: list = []
        for child in children:
            part = self.resolve(child, depth + 1)
            if not isinstance(part, list):
                raise CompositionError("Concat operands must resolve to lists")
            result.extend(part)
        return result


def compose_document(value: Any, fetch: Callable[[PresetReference], tuple[Any, int]], *,
                     max_bytes: int = 512_000) -> Any:
    """Resolve in trusted memory only. Do not return or log the expanded document publicly."""
    inspect_document(value)
    result = _DocumentExpansion(fetch).resolve(value, 0)
    if _json_size(result, "Expanded preset is not JSON") > max_bytes:
        raise CompositionError("Expanded preset exceeds the target document size")
    return result


def dependency_keys(value: Any) -> list[dict[str, str]]:
    return [{"kind": kind, "id": identifier} for kind, identifier in sorted({
        ref.resource() for ref in inspect_document(value)
    })]


def affected_blocks(rows: list[dict], *, kind: str, identifier: str) -> list[dict]:
    """Compute transitive reverse dependency impact without exposing private data."""
    pending = {(kind, identifier)}
    included: dict[str, dict] = {}
    while True:
        changed = False
        for row in rows:
            if row["id"] in included:
                continue
            deps = row.get("dependencies") or []
            if any((dep.get("kind"), dep.get("id")) in pending for dep in deps):
                included[row["id"]] = {"id": row["id"], "name": row["name"],
                                       "revision": row["revision"], "engine": row["engine"]}
                pending.add(("block", row["id"]))
                changed = True
        if not changed:
            return sorted(included.values(), key=lambda row: (row["name"], row["id"]))


@dataclass(frozen=True)
class PresetMaterial:
    value: object = field(repr=False)
    revision: int
    engine: str | None = None


def require_preset_material(reference: PresetReference, material: PresetMaterial | None, engine: str) -> PresetMaterial:
    if reference.kind == "tls":
        if material is None:
            raise CompositionError("Referenced TLS certificate does not exist")
        return material
    if material is None:
        raise CompositionError("Referenced block does not exist")
    if material.engine not in {"any", engine}:
        raise CompositionError("Referenced block does not support this engine")
    return material
