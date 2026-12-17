"""Bounded JSON Pointer operations for private, Node-facing native block overlays.

Only trusted Backend compilation calls these helpers. Native saved source remains
valid and encrypted independently from a reference's resolved secret material.
"""

import hashlib
from copy import deepcopy
from typing import Any

from app.composable_presets.domain import CompositionError, merge_documents

_FORBIDDEN = frozenset({"__proto__", "prototype", "constructor"})


def pointer_tokens(pointer: str) -> list[str]:
    if not isinstance(pointer, str) or not 1 <= len(pointer) <= 256 or not pointer.startswith("/"):
        raise CompositionError("Native preset target must use an absolute JSON Pointer")
    parts = pointer[1:].split("/")
    if not 1 <= len(parts) <= 13:
        raise CompositionError("Native preset JSON Pointer is too deep")
    tokens: list[str] = []
    for part in parts:
        if any(part[i] == "~" and (i + 1 == len(part) or part[i + 1] not in "01") for i in range(len(part))):
            raise CompositionError("Invalid native preset JSON Pointer escape")
        token = part.replace("~1", "/").replace("~0", "~")
        if not token or token in _FORBIDDEN:
            raise CompositionError("Reserved or empty native preset JSON Pointer segment")
        tokens.append(token)
    if tokens[0] in {"inbounds", "outbounds", "groups", "certificates"} and len(tokens) >= 2:
        return tokens
    if not tokens[0].isascii() or not tokens[0].isdecimal() or str(int(tokens[0])) != tokens[0]:
        raise CompositionError("Unknown preset section")
    return tokens


def entry_pointer(entry: dict) -> str:
    if "name" in entry:
        section, name = "inbounds", entry["name"]
    elif "pem" in entry:
        section, name = "certificates", entry["pem"]
    elif "client_group" in entry:
        leaf = entry.get("client_chain")
        outbound = ("anti_dpi" in entry or set(entry) == {"client_group", "client_chain"}
                    and isinstance(leaf, dict) and ("address" in leaf and "protocol" in leaf and "name" not in leaf
                       or leaf == {"protocol": {"type": "direct"}}))
        section, name = ("outbounds" if outbound else "groups"), entry["client_group"]
    else:
        return "/settings"
    return "/" + section + "/" + name.replace("~", "~0").replace("/", "~1")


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


def _resolve_tokens(source: list[dict], pointer: str) -> list[str]:
    parts = pointer_tokens(pointer)
    if parts[0].isdecimal():
        return parts
    prefix = "/" + parts[0] + "/" + parts[1].replace("~", "~0").replace("/", "~1")
    found = [i for i, entry in enumerate(source) if entry_pointer(entry) == prefix]
    if len(found) != 1:
        raise CompositionError("Unknown named preset target")
    tail = parts[2:]
    if parts[0] == "inbounds" and tail[:1] == ["listen"]:
        tail[0] = "address"
    if parts[0] == "outbounds" and tail and tail[0] != "anti_dpi":
        if tail[0] == "server":
            tail[0] = "address"
        tail.insert(0, "client_chain")
    return [str(found[0]), *tail]


_TARGET_MAPS = frozenset({"tls_targets", "sni_targets", "reality_targets"})


def _indexed_target_key(container: dict, token: str, *, parent_key: str | None) -> str:
    """Resolve SNI-keyed maps by deterministic index without exposing hostnames.

    Other dictionary keys retain standard JSON Pointer semantics. This is
    Backend-only; public TLS binding pointers contain no secret SNI names.
    """
    if parent_key not in _TARGET_MAPS:
        return token
    if not token.isascii() or not token.isdecimal() or str(int(token)) != token:
        raise CompositionError("Native TLS target requires its safe numeric index")
    ordered = sorted(container)
    index = int(token)
    if index >= len(ordered):
        raise CompositionError("Protected TLS target index is unavailable")
    return ordered[index]


def _native_pointer_node(source: list[dict], pointer: str) -> Any:
    value: Any = source
    previous: str | None = None
    for token in _resolve_tokens(source, pointer):
        if isinstance(value, list):
            if not token.isascii() or not token.isdecimal() or str(int(token)) != token:
                raise CompositionError("Native preset array index is invalid")
            index = int(token)
            if index >= len(value):
                raise CompositionError("Native preset array index is unavailable")
            value = value[index]
        elif isinstance(value, dict):
            key = _indexed_target_key(value, token, parent_key=previous)
            if key not in value:
                raise CompositionError("Protected native field is unavailable")
            value = value[key]
        else:
            raise CompositionError("Protected native pointer crosses a scalar")
        previous = token
    return value


def compatible_tls_pair_target(source: list[dict], pointer: str) -> bool:
    """Only a real certificate-bearing TLS target with no external source.

    This is separate from index resolution: a REALITY target must never be
    treated as a certificate target just because both live in a TLS listener.
    """
    try:
        tokens = _resolve_tokens(source, pointer)
        if (len(tokens) != 4 or tokens[1] != "protocol"
                or tokens[2] not in {"tls_targets", "sni_targets"}):
            return False
        entry = source[int(tokens[0])]
        protocol = entry.get("protocol")
        if not isinstance(protocol, dict) or protocol.get("type") != "tls":
            return False
        target = _native_pointer_node(source, pointer)
        return (isinstance(target, dict) and isinstance(target.get("protocol"), dict)
                and not target.get("certificate_source")
                and target.get("certificate_binding") is None)
    except (CompositionError, IndexError, KeyError, TypeError, AttributeError):
        return False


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


def apply_overlay(source: list[dict], *, pointer: str, mode: str, material: Any) -> list[dict]:
    """Apply a resolved private fragment to one target, preserving all other values."""
    check_overlay(mode, pointer)
    tokens = _resolve_tokens(source, pointer)
    result = deepcopy(source)
    parent: Any = result
    previous: str | None = None
    for token in tokens[:-1]:
        if isinstance(parent, list):
            if not token.isascii() or not token.isdecimal() or str(int(token)) != token or int(token) >= len(parent):
                raise CompositionError("Native preset JSON Pointer array index is out of range")
            parent = parent[int(token)]
        elif isinstance(parent, dict):
            key = _indexed_target_key(parent, token, parent_key=previous)
            if key not in parent:
                raise CompositionError("Native preset JSON Pointer parent is unavailable")
            parent = parent[key]
        else:
            raise CompositionError("Native preset JSON Pointer crosses a scalar")
        previous = token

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
        key = _indexed_target_key(parent, last, parent_key=previous)
        if key not in parent:
            raise CompositionError("Native preset overlay target is unavailable")
        parent[key] = merge(parent[key])
    else:
        raise CompositionError("Native preset JSON Pointer parent is not a container")
    return result


def _get_pointer_value(source: list[dict], pointer: str) -> Any:
    return _native_pointer_node(source, pointer)


def _owned_collection_identity(source: list[dict], pointer: str) -> tuple | None:
    """Freeze owner identity for indexed path/peer fields, without exposing keys.

    If a hop or peer moves, comparing only the JSON Pointer's leaf value is
    insufficient: two peers may have identical MTU/AllowedIPs while owning
    different credentials. All comparisons occur inside the trusted Backend.
    """
    parts = _resolve_tokens(source, pointer)
    if len(parts) < 4:
        return None
    owner = _tls_target_owner(source, parts)
    if owner is not None:
        return ("tls-target", owner)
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
            is_tls_pair = (binding.get("block_kind") == "tls-pair" and
                           binding["insertion_mode"] == "merge" and
                           compatible_tls_pair_target(original, pointer) and
                           compatible_tls_pair_target(updated, pointer))
            if is_tls_pair and isinstance(old, dict) and isinstance(new, dict):
                # TLS overlays replace only cert/key at private composition.
                # A password or UUID change inside the target's underlying
                # protocol must not force detaching the certificate.
                source_old = {key: value for key, value in old.items() if key != "protocol"}
                source_new = {key: value for key, value in new.items() if key != "protocol"}
                if (source_old != source_new or
                        old["protocol"].get("type") != new["protocol"].get("type")):
                    raise CompositionError("Protected TLS certificate target was modified")
            elif old != new or type(old) is not type(new):
                raise CompositionError("Protected preset field was modified")
            if _owned_collection_identity(original, pointer) != _owned_collection_identity(updated, pointer):
                raise CompositionError("Protected preset hop or peer moved")
        except (IndexError, KeyError, TypeError, AttributeError) as exc:
            raise CompositionError("Protected preset target changed") from exc
