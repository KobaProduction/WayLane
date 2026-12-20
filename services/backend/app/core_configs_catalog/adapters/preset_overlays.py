"""Bounded JSON Pointer operations for private, Node-facing native block overlays.

Only trusted Backend compilation calls these helpers. Native saved source remains
valid and encrypted independently from a reference's resolved secret material.
"""

import hashlib
from copy import deepcopy
from typing import Any

from app.composable_presets.domain import CompositionError, merge_documents
from app.composable_presets.domain.semantics import PORTABLE_REALITY
from app.core_configs_catalog.domain.owner_pointer import (
    NativePointerError,
    compatible_tls_pair_target,
    entry_pointer,
    indexed_target_key,
    native_pointer_node,
    pointer_tokens as parse_pointer,
    resolve_tokens,
)


def pointer_tokens(pointer: str) -> list[str]:
    try:
        return parse_pointer(pointer)
    except NativePointerError as exc:
        raise CompositionError(str(exc)) from None


def _resolve_tokens(source: list[dict], pointer: str) -> list[str]:
    try:
        return resolve_tokens(source, pointer)
    except NativePointerError as exc:
        raise CompositionError(str(exc)) from None


def _indexed_target_key(container: dict, token: str, *, parent_key: str | None) -> str:
    try:
        return indexed_target_key(container, token, parent_key=parent_key)
    except NativePointerError as exc:
        raise CompositionError(str(exc)) from None


def named_pointer(source: list[dict], pointer: str) -> str:
    parts = pointer_tokens(pointer)
    if not parts[0].isdecimal():
        return pointer
    index = int(parts[0])
    if index >= len(source):
        raise CompositionError("Preset target no longer exists")
    prefix = entry_pointer(source[index])
    tail = parts[1:]
    if prefix.startswith("/outbounds/") and tail[:1] == ["client_chain"]:
        tail = tail[1:]
        if tail[:1] == ["address"]:
            tail[0] = "server"
    if prefix.startswith("/inbounds/") and tail[:1] == ["address"]:
        tail[0] = "listen"
    result = prefix + "".join("/" + part.replace("~", "~0").replace("/", "~1") for part in tail)
    pointer_tokens(result)
    return result


def _native_pointer_node(source: list[dict], pointer: str) -> Any:
    try:
        return native_pointer_node(source, pointer)
    except NativePointerError as exc:
        raise CompositionError(str(exc)) from None


_TARGET_MAPS = frozenset({"tls_targets", "sni_targets", "reality_targets"})


def _tls_target_owner(source: list[dict], tokens: list[str]) -> tuple[str, str, int] | None:
    if len(tokens) < 4 or tokens[1] != "protocol" or tokens[2] not in _TARGET_MAPS:
        return None
    entry_index = int(tokens[0])
    entry = source[entry_index]
    protocol = entry.get("protocol")
    if not isinstance(protocol, dict) or protocol.get("type") != "tls":
        raise CompositionError("Protected TLS owner protocol changed")
    targets = protocol.get(tokens[2])
    if not isinstance(targets, dict):
        raise CompositionError("Protected TLS target map is unavailable")
    name = _indexed_target_key(targets, tokens[3], parent_key=tokens[2])
    value = targets[name]
    if not isinstance(value, dict) or not isinstance(value.get("protocol"), dict):
        raise CompositionError("Protected TLS target requires a native protocol")
    return (entry.get("name", ""), name, int(tokens[3]))


def target_identity(source: list[dict], pointer: str) -> str:
    """Freeze the original entry identity so index reordering fails closed."""
    tokens = _resolve_tokens(source, pointer)
    index = int(tokens[0])
    if index >= len(source):
        raise CompositionError("Native preset target index is outside saved native entries")
    entry = source[index]
    owner = _tls_target_owner(source, tokens)
    if owner is not None:
        # Include the target key and positional index without storing it in
        # plaintext binding metadata or returning it in the API.
        digest = hashlib.sha256(repr(owner).encode()).hexdigest()[:32]
        return f"tls-target:{digest}"
    # Only new peer bindings need positional identity in the durable metadata.
    # Existing egress bindings retain their established identity contract;
    # native edits already verify their hop ownership before saving.
    child_owner = (_owned_collection_identity(source, pointer)
                   if tokens[1:3] == ["protocol", "peers"] else None)
    if child_owner is not None:
        digest = hashlib.sha256(repr(child_owner).encode()).hexdigest()[:32]
        return f"wg-peer:{digest}"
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


def _overlay_array_position(parent: list, token: str) -> int:
    if not token.isascii() or not token.isdecimal() or str(int(token)) != token or int(token) >= len(parent):
        raise CompositionError("Native preset JSON Pointer array index is out of range")
    return int(token)


def _overlay_slot(parent: Any, token: str, previous: str | None, *, final: bool) -> int | str:
    if isinstance(parent, list):
        return _overlay_array_position(parent, token)
    if isinstance(parent, dict):
        key = _indexed_target_key(parent, token, parent_key=previous)
        if key not in parent:
            label = "overlay target" if final else "JSON Pointer parent"
            raise CompositionError(f"Native preset {label} is unavailable")
        return key
    if final:
        raise CompositionError("Native preset JSON Pointer parent is not a container")
    raise CompositionError("Native preset JSON Pointer crosses a scalar")


def _merge_overlay_value(current: Any, mode: str, material: Any) -> Any:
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


def apply_overlay(source: list[dict], *, pointer: str, mode: str, material: Any) -> list[dict]:
    """Apply a resolved private fragment to one target, preserving all other values."""
    check_overlay(mode, pointer)
    tokens = _resolve_tokens(source, pointer)
    result = deepcopy(source)
    parent: Any = result
    previous: str | None = None
    for token in tokens[:-1]:
        parent = parent[_overlay_slot(parent, token, previous, final=False)]
        previous = token
    slot = _overlay_slot(parent, tokens[-1], previous, final=True)
    # Never invent a field after a saved document changed.
    parent[slot] = _merge_overlay_value(parent[slot], mode, material)
    return result


def _get_pointer_value(source: list[dict], pointer: str) -> Any:
    return _native_pointer_node(source, pointer)


def _stable_hop_protocol(protocol: Any) -> tuple:
    if not isinstance(protocol, dict):
        raise CompositionError("Protected outgoing hop protocol is unavailable")
    kind = protocol.get("type")
    if kind == "wireguard":
        return (kind, protocol.get("private_key"), protocol.get("public_key"))
    if kind == "reality":
        inner = protocol.get("protocol")
        return (kind, protocol.get("public_key"), inner.get("user_id") if isinstance(inner, dict) else None)
    raise CompositionError("Protected outgoing hop requires native review")


def _owned_egress_hop(source: list[dict], parts: list[str]) -> tuple:
    if not (parts[2].isdecimal() and parts[4].isdecimal()):
        raise CompositionError("Protected outgoing path indices are malformed")
    group = source[int(parts[0])]
    path_index, hop_index = int(parts[2]), int(parts[4])
    path = group["client_chains"][path_index]
    hops = path["chain"]
    stable = _stable_hop_protocol(hops[hop_index]["protocol"])
    first = hops[0]
    owner = path.get("name") or (first.get("name") if isinstance(first, dict) else None)
    return (group.get("client_group"), owner, path_index, hop_index, stable)


def _owned_peer(source: list[dict], parts: list[str]) -> tuple:
    if not parts[3].isdecimal():
        raise CompositionError("Protected WireGuard peer position is invalid")
    entry = source[int(parts[0])]
    peer_index = int(parts[3])
    peer = entry["protocol"]["peers"][peer_index]
    return (entry.get("name"), "wireguard-peer", peer_index, peer.get("public_key"))


def _owned_collection_identity(source: list[dict], pointer: str) -> tuple | None:
    """Freeze private owner identity for indexed path, peer and TLS fields."""
    parts = _resolve_tokens(source, pointer)
    if len(parts) < 4:
        return None
    owner = _tls_target_owner(source, parts)
    if owner is not None:
        return ("tls-target", owner)
    if parts[1] == "client_chains" and len(parts) >= 6 and parts[3] == "chain":
        return _owned_egress_hop(source, parts)
    if parts[1:3] == ["protocol", "peers"]:
        return _owned_peer(source, parts)
    return None


def _tls_pair_overlay(binding: dict, original: list[dict], updated: list[dict], pointer: str) -> bool:
    return (binding.get("block_kind") == "tls-pair" and
            binding["insertion_mode"] == "merge" and
            compatible_tls_pair_target(original, pointer) and
            compatible_tls_pair_target(updated, pointer))


def _assert_same_tls_target(old: dict, new: dict) -> None:
    # Cert/key overlays do not own underlying credentials, only their protocol type.
    source_old = {key: value for key, value in old.items() if key != "protocol"}
    source_new = {key: value for key, value in new.items() if key != "protocol"}
    if source_old != source_new or old["protocol"].get("type") != new["protocol"].get("type"):
        raise CompositionError("Protected TLS certificate target was modified")


def _reality_access_change(binding: dict, old: Any, new: Any) -> bool:
    """A REALITY material preset owns the target, excluding the VLESS access mode."""
    if binding.get("block_kind") != PORTABLE_REALITY or binding["insertion_mode"] != "merge":
        return False
    if not isinstance(old, dict) or not isinstance(old.get("protocol"), dict):
        return False
    leaf = old["protocol"]
    if leaf.get("type") != "vless" or "user_id" not in leaf:
        return False
    managed = {key: value for key, value in leaf.items() if key != "user_id"}
    return new == {**old, "protocol": {**managed, "managed_users": True}}


def _assert_same_binding(original: list[dict], updated: list[dict], binding: dict, pointer: str) -> None:
    if target_identity(original, pointer) != target_identity(updated, pointer):
        raise CompositionError("Protected preset entry moved or changed")
    old = _get_pointer_value(original, pointer)
    new = _get_pointer_value(updated, pointer)
    if _tls_pair_overlay(binding, original, updated, pointer) and isinstance(old, dict) and isinstance(new, dict):
        _assert_same_tls_target(old, new)
    elif (old != new or type(old) is not type(new)) and not _reality_access_change(binding, old, new):
        raise CompositionError("Protected preset field was modified")
    if _owned_collection_identity(original, pointer) != _owned_collection_identity(updated, pointer):
        raise CompositionError("Protected preset hop or peer moved")


def assert_preserved_binding_targets(
    original: list[dict], updated: list[dict], bindings: list[dict],
) -> None:
    """Reject writes that retarget or shadow a protected preset."""
    for binding in bindings:
        pointer = binding["target_pointer"]
        if binding["insertion_mode"] == "append":
            continue
        if not pointer:
            raise CompositionError("Protected preset target is missing")
        try:
            _assert_same_binding(original, updated, binding, pointer)
        except (IndexError, KeyError, TypeError, AttributeError) as exc:
            raise CompositionError("Protected preset target changed") from exc
