"""Pure engine-specific admission for protected whole-document preset references."""

from collections.abc import Callable
from typing import Any

from app.core_configs_catalog.domain import append_native_operator_entries

NATIVE_BLOCK_KINDS = frozenset({"native.listener", "native.egress", "native.entries"})


def native_block_entries(kind: str, expanded: Any) -> list[dict]:
    """Admit only explicit BlazeCore entry shapes after trusted AST expansion."""
    if kind == "native.listener":
        if not isinstance(expanded, dict) or "client_group" in expanded or "pem" in expanded or "name" not in expanded:
            raise ValueError("Native listener preset must contain one named listener object")
        return [expanded]
    if kind == "native.egress":
        if not isinstance(expanded, dict) or "client_group" not in expanded:
            raise ValueError("Native egress preset must contain one client group object")
        return [expanded]
    if kind == "native.entries":
        if not isinstance(expanded, list) or not 1 <= len(expanded) <= 3 or any(not isinstance(item, dict) for item in expanded):
            raise ValueError("Native entries preset must contain 1–3 native objects")
        return expanded
    raise ValueError("Preset kind is not supported by BlazeCore native entry composition")


def merge_native_blocks(source: list[dict], parts: list[tuple[str, Any]], *, validate: Callable[[list[dict], dict], object],
) -> list[dict]:
    """Append resolved entries in recorded binding order; never coerce Xray JSON."""
    result = source
    for kind, expanded in parts:
        result = append_native_operator_entries(result, native_block_entries(kind, expanded))
    validate(result, {})
    return result


def public_native_block_names(kind: str, expanded: Any) -> list[dict[str, str]]:
    """Only a minimal safe preflight projection, never protocol/body values."""
    return [{"name": str(entry.get("name") or entry.get("client_group") or entry.get("pem") or ""),
             "kind": ("listener" if "name" in entry else "egress" if "client_group" in entry else "pem")}
            for entry in native_block_entries(kind, expanded)]
