"""Protocol shape and safe endpoint inventories for the native editor."""

from collections.abc import Callable
from copy import deepcopy
from ipaddress import ip_address
from uuid import UUID

TCP = {"vless", "vmess", "trojan", "shadowsocks", "http", "socks", "snell"}
QUIC = {"tuic", "hysteria2"}
TLS = {"vless", "vmess", "trojan", "anytls", "naiveproxy"}


_INBOUND_BASE = {"http", "shadowsocks", "tuic", "vmess", "vless", "trojan", "snell"}
_INNER_TRANSPORT = {"vless", "vmess", "trojan"}
_WRAPPERS = {"ws", "xhttp", "shadowtls"}
_TLS_NAMED_USERS = {"naiveproxy", "anytls"}


def _outbound_endpoint(entry: dict) -> dict | None:
    if set(entry) != {"client_group", "client_chain"}:
        return None
    chain = entry["client_chain"]
    return chain if isinstance(chain, dict) and isinstance(chain.get("address"), str) else None


def _inner_tls_protocol(protocol: dict, outbound: bool) -> dict | None:
    if outbound:
        inner = protocol.get("protocol", {})
    else:
        if set(protocol) != {"type", "default_target"}:
            return None
        target = protocol["default_target"]
        if not isinstance(target, dict):
            return None
        inner = target.get("protocol", {})
    return inner if isinstance(inner, dict) else None


def _tls_kind(protocol: dict, outbound: bool) -> str | None:
    kind = protocol.get("type")
    if not outbound and kind in _TLS_NAMED_USERS:
        users = protocol.get("users")
        if not isinstance(users, list) or len(users) != 1 or not isinstance(users[0], dict):
            return None
    return "tls-" + kind if kind in TLS else None


def _wrapped_kind(protocol: dict, kind: str) -> str | None:
    inner = protocol.get("protocol")
    if not isinstance(inner, dict) or inner.get("type") not in _INNER_TRANSPORT:
        return None
    return ("ws" if kind == "websocket" else kind) + "-" + inner["type"]


def endpoint_kind(entry: dict, outbound: bool) -> str | None:
    if outbound:
        entry = _outbound_endpoint(entry)
        if entry is None:
            return None
    protocol = entry.get("protocol")
    if not isinstance(protocol, dict):
        return None
    kind = protocol.get("type")
    if kind == "tls":
        protocol = _inner_tls_protocol(protocol, outbound)
        if protocol is None:
            return None
        kind = _tls_kind(protocol, outbound)
    elif outbound and kind in _WRAPPERS | {"websocket"}:
        kind = _wrapped_kind(protocol, kind)
    elif kind not in (TCP | QUIC if outbound else _INBOUND_BASE):
        return None
    return None if protocol.get("managed_users") else kind


def endpoint_list(entries: list[dict]) -> list[dict]:
    return [{"name": entry["name"], "address": entry["address"], "kind": kind}
            for entry in entries if "name" in entry and (kind := endpoint_kind(entry, False))]


def _endpoint(address: str, outbound: bool) -> None:
    host, _, port = address.rpartition(":")
    if not host or not port.isdecimal() or not (1 if outbound else 1024) <= int(port) <= 65535:
        raise ValueError("Invalid endpoint")
    try:
        ip_address(host.strip("[]"))
    except ValueError:
        if not outbound or not all(label and label.replace("-", "").isascii()
                                    and label.replace("-", "").isalnum() for label in host.split(".")):
            raise ValueError("Invalid endpoint address") from None


def _check_supported_kind(wrapper: str, base: str, outbound: bool, *, tls: bool) -> None:
    if tls:
        supported = base in TLS
    elif wrapper:
        supported = outbound and wrapper in _WRAPPERS and base in _INNER_TRANSPORT
    else:
        supported = base in TCP | QUIC
    if not supported:
        raise ValueError("Unsupported protocol")


def _new_inbound(entry: dict, name: str, base: str) -> dict:
    entry.update(
        name=name,
        transport="quic" if base in QUIC else "tcp",
        rules=[{
            "conditions": {"any_destination": True},
            "action": "allow",
            "client_chain": {"protocol": {"type": "direct"}},
        }],
    )
    return entry


def _add_certificate_pair(entries: list[dict], entry: dict, change: dict, *, tls: bool,
                          validate_certificate: Callable[[str, str], object]) -> None:
    cert, key = change.get("certificate"), change.get("private_key")
    if not cert or not key:
        raise ValueError("Certificate pair required")
    validate_certificate(cert, key)
    name = change["name"]
    pair = {"cert": name + "-cert", "key": name + "-key"}
    entries.extend([{"pem": pair["cert"], "data": cert}, {"pem": pair["key"], "data": key}])
    if tls:
        entry["protocol"] = {"type": "tls", "default_target": {**pair, "protocol": entry["protocol"]}}
    else:
        entry["quic_settings"] = pair


def _initial_protocol_options(entry: dict, base: str, wrapper: str, outbound: bool) -> None:
    if outbound and wrapper:
        entry["protocol"] = {"type": wrapper, "protocol": entry["protocol"]}
        if wrapper == "xhttp":
            entry["protocol"]["mode"] = "packet-up"
    if base == "naiveproxy":
        parent = entry["protocol"] if outbound else entry["protocol"]["default_target"]
        parent["alpn_protocols"] = ["h2"]
    if not outbound and base in _TLS_NAMED_USERS:
        entry["protocol"]["default_target"]["protocol"]["users"] = [{}]


def _create_endpoint(entries: list[dict], change: dict, wrapper: str, base: str, outbound: bool, *, tls: bool,
                     validate_certificate: Callable[[str, str], object]) -> dict:
    if not outbound and change["protocol"] in {"hysteria2", "socks"}:
        raise ValueError("Use the dedicated listener editor")
    name = change["name"]
    entry = {"protocol": {"type": base}}
    if outbound:
        entries.append({"client_group": name, "client_chain": entry})
    else:
        entries.append(_new_inbound(entry, name, base))
    if base in {"vmess", "shadowsocks", "snell"}:
        entry["protocol"]["cipher"] = "aes-128-gcm"
    if not outbound and (tls or base in QUIC):
        _add_certificate_pair(entries, entry, change, tls=tls, validate_certificate=validate_certificate)
    _initial_protocol_options(entry, base, wrapper, outbound)
    return entry


def _edit_address(entry: dict, change: dict, outbound: bool) -> None:
    if address := change.get("address"):
        _endpoint(address, outbound)
        entry["address"] = address
    if not entry.get("address"):
        raise ValueError("Address required")


def _update_tls_wrapper(protocol: dict, change: dict, outbound: bool) -> dict:
    if not outbound:
        return protocol["default_target"]["protocol"]
    if change.get("sni"):
        protocol["sni_hostname"] = change["sni"]
    if not protocol.get("sni_hostname"):
        raise ValueError("TLS server name required")
    return protocol["protocol"]


def _update_shadowtls_wrapper(protocol: dict, change: dict) -> None:
    if change.get("wrapper_password"):
        protocol["password"] = change["wrapper_password"]
    if change.get("sni"):
        protocol["sni_hostname"] = change["sni"]
    if not protocol.get("password"):
        raise ValueError("ShadowTLS password required")


def _update_wrapper(protocol: dict, change: dict, wrapper: str, outbound: bool, *, tls: bool) -> dict:
    if not wrapper:
        return protocol
    if tls:
        return _update_tls_wrapper(protocol, change, outbound)
    if wrapper == "shadowtls":
        _update_shadowtls_wrapper(protocol, change)
    else:
        _update_wrapper_path(protocol, change, wrapper)
    return protocol["protocol"]


def _update_wrapper_path(protocol: dict, change: dict, wrapper: str) -> None:
    key = "path" if wrapper == "xhttp" else "matching_path"
    if change.get("path"):
        protocol[key] = change["path"]
    if not protocol.get(key, "").startswith("/"):
        raise ValueError("Expected a path starting with /")


def _update_protocol_options(protocol: dict, change: dict, base: str) -> None:
    if change.get("cipher"):
        allowed = {
            "shadowsocks": {"aes-128-gcm", "aes-256-gcm", "chacha20-ietf-poly1305"},
            "vmess": {"any", "aes-128-gcm", "chacha20-poly1305"},
        }.get(base, set())
        if change["cipher"] not in allowed:
            raise ValueError("Unsupported cipher")
        protocol["cipher"] = change["cipher"]
    if change.get("udp_enabled") is not None:
        if base not in {"shadowsocks", "snell", "vmess", "vless", "socks", "anytls"}:
            raise ValueError("Unsupported UDP option")
        protocol["udp_enabled"] = change["udp_enabled"]


def _update_uuid(protocol: dict, change: dict, base: str) -> None:
    key = "uuid" if base == "tuic" else "user_id"
    if identity := change.get("uuid"):
        value = UUID(identity)
        if not value.int:
            raise ValueError("Invalid user ID")
        protocol[key] = str(value)
    if not protocol.get(key):
        raise ValueError("User ID required")


def _update_user_identity(protocol: dict, change: dict, base: str, outbound: bool) -> None:
    if base in {"vless", "vmess", "tuic"}:
        _update_uuid(protocol, change, base)
    if base == "naiveproxy" or (base == "anytls" and not outbound):
        key = "name" if base == "anytls" else "username"
        if change.get("username"):
            protocol[key] = change["username"]
        if not protocol.get(key):
            raise ValueError("User name required")


def _update_credentials(protocol: dict, change: dict, base: str, outbound: bool) -> None:
    if not outbound and base in _TLS_NAMED_USERS:
        protocol = protocol["users"][0]
    _update_user_identity(protocol, change, base, outbound)
    if base in {"http", "socks"} and change.get("username"):
        protocol["username"] = change["username"]
    if base in {"vless", "vmess"}:
        return
    if change.get("password"):
        protocol["password"] = change["password"]
    if base in {"http", "socks"}:
        if bool(protocol.get("username")) != bool(protocol.get("password")):
            raise ValueError("Incomplete credentials")
    elif not protocol.get("password"):
        raise ValueError("Password required")


def _edit_protocol(entry: dict, change: dict, wrapper: str, base: str, outbound: bool, *, tls: bool) -> None:
    _edit_address(entry, change, outbound)
    if outbound and base in QUIC and change.get("sni"):
        entry.setdefault("quic_settings", {})["sni_hostname"] = change["sni"]
    protocol = _update_wrapper(entry["protocol"], change, wrapper, outbound, tls=tls)
    _update_protocol_options(protocol, change, base)
    _update_credentials(protocol, change, base, outbound)


def rewrap_tcp_endpoint(original: dict, target: dict, validate_certificate: Callable[[str, str], object]) -> list[dict]:
    """Preserve the original protocol options and credentials when changing TLS only."""
    listener = deepcopy(original)
    inner = listener["protocol"]
    if inner["type"] == "tls":
        listener["protocol"] = inner["default_target"]["protocol"]
    tls = target["protocol"].startswith("tls-")
    result = [listener]
    if tls:
        _add_certificate_pair(result, listener, target, tls=True, validate_certificate=validate_certificate)
    elif target.get("certificate") or target.get("private_key"):
        raise ValueError("Unexpected certificate for unencrypted endpoint")
    wrapper, _, base = target["protocol"].rpartition("-")
    _edit_protocol(listener, target, wrapper, base, False, tls=tls)
    return result


def edit_endpoint(entries: list[dict], change: dict, *, validate_certificate: Callable[[str, str], object]) -> list[dict]:
    result = deepcopy(entries)
    outbound = change["direction"] == "outbound"
    name, kind = change["name"], change["protocol"]
    field = "client_group" if outbound else "name"
    existing = next((e for e in result if e.get(field) == name), None)
    if change["create"] != (existing is None) or existing and endpoint_kind(existing, outbound) != kind:
        raise ValueError("Endpoint changed or unavailable")
    wrapper, _, base = kind.rpartition("-")
    tls = kind.startswith("tls-")
    _check_supported_kind(wrapper, base, outbound, tls=tls)
    if existing is None:
        entry = _create_endpoint(result, change, wrapper, base, outbound, tls=tls, validate_certificate=validate_certificate)
    else:
        entry = existing["client_chain"] if outbound else existing
        if change.get("certificate") or change.get("private_key"):
            raise ValueError("Use certificate rotation")
    _edit_protocol(entry, change, wrapper, base, outbound, tls=tls)
    return result
