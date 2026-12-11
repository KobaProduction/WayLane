"""Bounded JSON Pointer operations for private, Node-facing native block overlays.

Only trusted Backend compilation calls these helpers. Native saved source remains
valid and encrypted independently from a reference's resolved secret material.
"""

from copy import deepcopy
from typing import Any

from app.composable_presets.domain import CompositionError, merge_documents

_FORBIDDEN = frozenset({"__proto__", "prototype", "constructor"})


def pointer_tokens(pointer: str) -> list[str]:
    if not isinstance(pointer, str) or not 1 <= len(pointer) <= 256 or not pointer.startswith("/"):
        raise CompositionError("Native preset target must use an absolute JSON Pointer")
    parts = pointer[1:].split("/")
    if not 1 <= len(parts) <= 12:
        raise CompositionError("Native preset JSON Pointer is too deep")
    tokens: list[str] = []
    for part in parts:
        if any(part[i] == "~" and (i + 1 == len(part) or part[i + 1] not in "01") for i in range(len(part))):
            raise CompositionError("Invalid native preset JSON Pointer escape")
        token = part.replace("~1", "/").replace("~0", "~")
        if not token or token in _FORBIDDEN:
            raise CompositionError("Reserved or empty native preset JSON Pointer segment")
        tokens.append(token)
    if not tokens[0].isascii() or not tokens[0].isdecimal() or str(int(tokens[0])) != tokens[0]:
        raise CompositionError("Native preset target must select an existing entry index")
    return tokens


def target_identity(source: list[dict], pointer: str) -> str:
    """Freeze the original entry identity so index reordering fails closed."""
    index = int(pointer_tokens(pointer)[0])
    if index >= len(source):
        raise CompositionError("Native preset target index is outside saved native entries")
    entry = source[index]
    for key, kind in (("name", "listener"), ("client_group", "egress"), ("pem", "pem")):
        value = entry.get(key)
        if isinstance(value, str) and value:
            return f"{kind}:{value}"
    raise CompositionError("Native preset target has no supported identity")


def check_overlay(mode: str, pointer: str | None) -> None:
    if mode == "append":
        if pointer is not None:
            raise CompositionError("Appending whole native blocks cannot specify a target pointer")
        return
    if mode not in {"replace", "merge", "concat"} or pointer is None:
        raise CompositionError("Native preset overlay needs replace, merge or concat and a JSON Pointer")
    pointer_tokens(pointer)


def apply_overlay(source: list[dict], *, pointer: str, mode: str, material: Any) -> list[dict]:
    """Apply a resolved private fragment to one target, preserving all other values."""
    check_overlay(mode, pointer)
    tokens = pointer_tokens(pointer)
    result = deepcopy(source)
    parent: Any = result
    for token in tokens[:-1]:
        if isinstance(parent, list):
            if not token.isascii() or not token.isdecimal() or str(int(token)) != token or int(token) >= len(parent):
                raise CompositionError("Native preset JSON Pointer array index is out of range")
            parent = parent[int(token)]
        elif isinstance(parent, dict):
            if token not in parent:
                raise CompositionError("Native preset JSON Pointer parent is unavailable")
            parent = parent[token]
        else:
            raise CompositionError("Native preset JSON Pointer crosses a scalar")

    def merge(current: Any) -> Any:
        if mode == "replace":
            return deepcopy(material)
        if mode == "merge":
            if not isinstance(current, dict) or not isinstance(material, dict):
                raise CompositionError("Native preset merge requires two objects")
            return merge_documents(current, material)
        if mode == "concat":
            if not isinstance(current, list) or not isinstance(material, list):
                raise CompositionError("Native preset concatenation requires two arrays")
            return deepcopy(current) + deepcopy(material)
        raise CompositionError("Unsupported native preset overlay mode")

    last = tokens[-1]
    if isinstance(parent, list):
        if not last.isascii() or not last.isdecimal() or str(int(last)) != last or int(last) >= len(parent):
            raise CompositionError("Native preset JSON Pointer array index is out of range")
        parent[int(last)] = merge(parent[int(last)])
    elif isinstance(parent, dict):
        # Never silently invent a field after a saved document changed.
        if last not in parent:
            raise CompositionError("Native preset overlay target is unavailable")
        parent[last] = merge(parent[last])
    else:
        raise CompositionError("Native preset JSON Pointer parent is not a container")
    return result


def _get_pointer_value(source: list[dict], pointer: str) -> Any:
    tokens = pointer_tokens(pointer)
    current: Any = source
    for token in tokens:
        if isinstance(current, list):
            if not token.isascii() or not token.isdecimal() or str(int(token)) != token:
                raise CompositionError("Protected target array index is invalid")
            index = int(token)
            if index >= len(current):
                raise CompositionError("Protected target array index is unavailable")
            current = current[index]
        elif isinstance(current, dict):
            if token not in current:
                raise CompositionError("Protected target field is unavailable")
            current = current[token]
        else:
            raise CompositionError("Protected target is no longer a container")
    return current


def _owned_collection_identity(source: list[dict], pointer: str) -> tuple | None:
    """Freeze owner identity for indexed path/peer fields, without exposing keys.

    If a hop or peer moves, comparing only the JSON Pointer's leaf value is
    insufficient: two peers may have identical MTU/AllowedIPs while owning
    different credentials. All comparisons occur inside the trusted Backend.
    """
    parts = pointer_tokens(pointer)
    if len(parts) < 4:
        return None
    if parts[1] == "client_chains" and len(parts) >= 6 and parts[3] == "chain":
        if not (parts[2].isdecimal() and parts[4].isdecimal()):
            raise CompositionError("Protected outgoing path indices are malformed")
        group = source[int(parts[0])]
        path = group["client_chains"][int(parts[2])]
        hops = path["chain"]
        hop = hops[int(parts[4])]
        protocol = hop["protocol"]
        if not isinstance(protocol, dict):
            raise CompositionError("Protected outgoing hop protocol is unavailable")
        kind = protocol.get("type")
        if kind == "wireguard":
            stable = (kind, protocol.get("private_key"), protocol.get("public_key"))
        elif kind == "reality":
            inner = protocol.get("protocol")
            stable = (kind, protocol.get("public_key"),
                      inner.get("user_id") if isinstance(inner, dict) else None)
        else:
            # Custom native hops are not semantically patchable through visual slots.
            raise CompositionError("Protected outgoing hop requires native review")
        first = hops[0]
        owner = path.get("name") or (first.get("name") if isinstance(first, dict) else None)
        return (group.get("client_group"), owner, int(parts[2]), int(parts[4]), stable)
    if parts[1:3] == ["protocol", "peers"] and len(parts) >= 4:
        if not parts[3].isdecimal():
            raise CompositionError("Protected WireGuard peer position is invalid")
        entry = source[int(parts[0])]
        peer = entry["protocol"]["peers"][int(parts[3])]
        return (entry.get("name"), "wireguard-peer", int(parts[3]), peer.get("public_key"))
    return None


def assert_preserved_binding_targets(
    original: list[dict], updated: list[dict], bindings: list[dict],
) -> None:
    """Reject native writes that would retarget or shadow a protected preset.

    A binding is a live overlay applied at the next explicit Node admission.
    Native writes to its source leaf or owner cannot silently override it.
    Appending a new independent path/entry still remains possible.
    """
    for binding in bindings:
        pointer = binding["target_pointer"]
        if binding["insertion_mode"] == "append":
            continue
        if not pointer:
            raise CompositionError("Protected preset target is missing")
        try:
            if target_identity(original, pointer) != target_identity(updated, pointer):
                raise CompositionError("Protected preset entry moved or changed")
            old = _get_pointer_value(original, pointer)
            new = _get_pointer_value(updated, pointer)
            if old != new or type(old) is not type(new):
                raise CompositionError("Protected preset field was modified")
            if _owned_collection_identity(original, pointer) != _owned_collection_identity(updated, pointer):
                raise CompositionError("Protected preset hop or peer moved")
        except (IndexError, KeyError, TypeError, AttributeError) as exc:
            raise CompositionError("Protected preset target changed") from exc
