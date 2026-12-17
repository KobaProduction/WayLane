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


def inspect_document(value: Any) -> list[PresetReference]:
    """Reject malformed references and unbounded structures before encryption."""
    try:
        encoded = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    except (TypeError, ValueError, OverflowError) as exc:
        raise CompositionError("Block must be a finite JSON document") from exc
    if len(encoded.encode("utf-8")) > MAX_BYTES:
        raise CompositionError("Block exceeds the maximum document size")
    visited = 0
    references: list[PresetReference] = []

    def visit(item: Any, depth: int) -> None:
        nonlocal visited
        visited += 1
        if visited > MAX_ELEMENTS or depth > MAX_DEPTH:
            raise CompositionError("Block nesting or element count exceeds the limit")
        if isinstance(item, str):
            ref = parse_reference(item)
            if ref:
                references.append(ref)
        elif isinstance(item, list):
            for child in item:
                visit(child, depth + 1)
        elif isinstance(item, dict):
            if any(not isinstance(key, str) or key.startswith("$preset") for key in item):
                raise CompositionError("Invalid or reserved block key")
            if "$merge" in item or "$concat" in item:
                if len(item) != 1:
                    raise CompositionError("Composition directive cannot be mixed with native fields")
                children = next(iter(item.values()))
                if not isinstance(children, list) or not 1 <= len(children) <= 16:
                    raise CompositionError("Composition directive needs 1–16 operands")
            for child in item.values():
                visit(child, depth + 1)

    visit(value, 0)
    if len(references) > MAX_REFERENCES:
        raise CompositionError("Block has too many preset references")
    return references


def merge_documents(base: dict, patch: dict) -> dict:
    """Deep merge objects in declared order; later scalar/array values replace earlier."""
    combined = deepcopy(base)
    for key, value in patch.items():
        if key in combined and isinstance(combined[key], dict) and isinstance(value, dict):
            combined[key] = merge_documents(combined[key], value)
        else:
            combined[key] = deepcopy(value)
    return combined


def compose_document(value: Any, fetch: Callable[[PresetReference], tuple[Any, int]], *,
                     max_bytes: int = 512_000) -> Any:
    """Resolve whole-value references within a trusted server scope; never a public preview.

    fetch is responsible for engine compatibility, authorization and decrypting the
    private material in trusted memory only. Neither this result nor fetch's data
    may be included in API responses or logs.
    """
    inspect_document(value)
    path: set[tuple[str, str]] = set()
    count = 0

    def resolve(item: Any, depth: int) -> Any:
        nonlocal count
        count += 1
        if depth > MAX_DEPTH or count > MAX_ELEMENTS:
            raise CompositionError("Expanded document exceeds recursion or element limits")
        if isinstance(item, str):
            ref = parse_reference(item)
            if ref is None:
                return item
            key = ref.resource()
            if key in path:
                raise CompositionError("Cyclic preset dependency")
            path.add(key)
            try:
                source, revision = fetch(ref)
                if ref.revision is not None and ref.revision != revision:
                    raise CompositionError("Pinned preset revision is stale")
                # Extract only after expanding. A referenced block may itself
                # contain an object, list or nested composition directive.
                selected = resolve(source, depth + 1)
                for name in ref.field:
                    if not isinstance(selected, dict) or name not in selected:
                        raise CompositionError("Referenced preset field is unavailable")
                    selected = selected[name]
                return selected
            finally:
                path.remove(key)
        if isinstance(item, list):
            return [resolve(child, depth + 1) for child in item]
        if isinstance(item, dict):
            if len(item) == 1 and "$merge" in item:
                result: dict = {}
                for child in item["$merge"]:
                    part = resolve(child, depth + 1)
                    if not isinstance(part, dict):
                        raise CompositionError("Merge operands must resolve to objects")
                    result = merge_documents(result, part)
                return result
            if len(item) == 1 and "$concat" in item:
                combined: list = []
                for child in item["$concat"]:
                    part = resolve(child, depth + 1)
                    if not isinstance(part, list):
                        raise CompositionError("Concat operands must resolve to lists")
                    combined.extend(part)
                return combined
            return {key: resolve(child, depth + 1) for key, child in item.items()}
        return item

    result = resolve(value, 0)
    try:
        size = len(json.dumps(result, ensure_ascii=False, allow_nan=False).encode())
    except (TypeError, ValueError, OverflowError) as exc:
        raise CompositionError("Expanded preset is not JSON") from exc
    if size > max_bytes:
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
