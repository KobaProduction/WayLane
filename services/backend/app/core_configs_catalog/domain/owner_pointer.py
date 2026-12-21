"""Pure pointer identity, shape and target eligibility for native catalog entries."""

from typing import Any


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


class NativePointerError(ValueError):
    """The pointer is outside the native source contract."""


_FORBIDDEN = frozenset({"__proto__", "prototype", "constructor"})


def pointer_tokens(pointer: str) -> list[str]:
    if not isinstance(pointer, str) or not 1 <= len(pointer) <= 256 or not pointer.startswith("/"):
        raise NativePointerError("Native preset target must use an absolute JSON Pointer")
    parts = pointer[1:].split("/")
    if not 1 <= len(parts) <= 13:
        raise NativePointerError("Native preset JSON Pointer is too deep")
    tokens: list[str] = []
    for part in parts:
        if any(part[i] == "~" and (i + 1 == len(part) or part[i + 1] not in "01") for i in range(len(part))):
            raise NativePointerError("Invalid native preset JSON Pointer escape")
        token = part.replace("~1", "/").replace("~0", "~")
        if not token or token in _FORBIDDEN:
            raise NativePointerError("Reserved or empty native preset JSON Pointer segment")
        tokens.append(token)
    if tokens[0] in {"inbounds", "outbounds", "groups", "certificates"} and len(tokens) >= 2:
        return tokens
    if not tokens[0].isascii() or not tokens[0].isdecimal() or str(int(tokens[0])) != tokens[0]:
        raise NativePointerError("Unknown preset section")
    return tokens


def resolve_tokens(source: list[dict], pointer: str) -> list[str]:
    parts = pointer_tokens(pointer)
    if parts[0].isdecimal():
        return parts
    prefix = "/" + parts[0] + "/" + parts[1].replace("~", "~0").replace("/", "~1")
    found = [i for i, entry in enumerate(source) if entry_pointer(entry) == prefix]
    if len(found) != 1:
        raise NativePointerError("Unknown named preset target")
    tail = parts[2:]
    if parts[0] == "inbounds" and tail[:1] == ["listen"]:
        tail[0] = "address"
    if parts[0] == "outbounds" and tail and tail[0] != "anti_dpi":
        if tail[0] == "server":
            tail[0] = "address"
        tail.insert(0, "client_chain")
    return [str(found[0]), *tail]


_TARGET_MAPS = frozenset({"tls_targets", "sni_targets", "reality_targets"})


def indexed_target_key(container: dict, token: str, *, parent_key: str | None) -> str:
    """Resolve SNI-keyed maps by deterministic index without exposing hostnames.

    Other dictionary keys retain standard JSON Pointer semantics. This is
    Backend-only; public TLS binding pointers contain no secret SNI names.
    """
    if parent_key not in _TARGET_MAPS:
        return token
    if not token.isascii() or not token.isdecimal() or str(int(token)) != token:
        raise NativePointerError("Native TLS target requires its safe numeric index")
    ordered = sorted(container)
    index = int(token)
    if index >= len(ordered):
        raise NativePointerError("Protected TLS target index is unavailable")
    return ordered[index]


def _slot(value: Any, token: str, previous: str | None) -> str | int:
    if isinstance(value, list):
        if not token.isascii() or not token.isdecimal() or str(int(token)) != token:
            raise NativePointerError("Native preset array index is invalid")
        if int(token) >= len(value):
            raise NativePointerError("Native preset array index is unavailable")
        return int(token)
    if not isinstance(value, dict):
        raise NativePointerError("Protected native pointer crosses a scalar")
    key = indexed_target_key(value, token, parent_key=previous)
    if key not in value:
        raise NativePointerError("Protected native target is unavailable")
    return key


def pointer_position(value: Any, tokens: list[str]) -> tuple[Any, str | int]:
    if not tokens:
        raise NativePointerError("Missing native preset target")
    previous = None
    for token in tokens[:-1]:
        value = value[_slot(value, token, previous)]
        previous = token
    return value, _slot(value, tokens[-1], previous)


def native_pointer_node(source: list[dict], pointer: str) -> Any:
    parent, key = pointer_position(source, resolve_tokens(source, pointer))
    return parent[key]


def compatible_tls_pair_target(source: list[dict], pointer: str) -> bool:
    """Only a real certificate-bearing TLS target with no external source.

    This is separate from index resolution: a REALITY target must never be
    treated as a certificate target just because both live in a TLS listener.
    """
    try:
        tokens = resolve_tokens(source, pointer)
        if (len(tokens) != 4 or tokens[1] != "protocol"
                or tokens[2] not in {"tls_targets", "sni_targets"}):
            return False
        entry = source[int(tokens[0])]
        protocol = entry.get("protocol")
        if not isinstance(protocol, dict) or protocol.get("type") != "tls":
            return False
        target = native_pointer_node(source, pointer)
        return (isinstance(target, dict) and isinstance(target.get("protocol"), dict)
                and not target.get("certificate_source")
                and target.get("certificate_binding") is None)
    except (NativePointerError, IndexError, KeyError, TypeError, AttributeError):
        return False
