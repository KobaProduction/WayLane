"""Typed endpoints. A blank credential field retains the stored value on update."""

from copy import deepcopy
from ipaddress import ip_address
from uuid import UUID

from app.operation.tls_presets import validate_certificate_pair

TCP = {"vless", "vmess", "trojan", "shadowsocks", "http", "socks", "snell"}
QUIC = {"tuic", "hysteria2"}
TLS = {"vless", "vmess", "trojan", "anytls", "naiveproxy"}


def endpoint_kind(entry: dict, outbound: bool) -> str | None:
    if outbound:
        if set(entry) != {"client_group", "client_chain"}:
            return None
        entry = entry["client_chain"]
        if not isinstance(entry, dict) or not isinstance(entry.get("address"), str):
            return None
    protocol = entry.get("protocol")
    if not isinstance(protocol, dict):
        return None
    kind = protocol.get("type")
    if kind == "tls":
        if outbound:
            protocol = protocol.get("protocol", {})
        else:
            if set(protocol) != {"type", "default_target"}:
                return None
            target = protocol["default_target"]
            if not isinstance(target, dict):
                return None
            protocol = target.get("protocol", {})
        if not isinstance(protocol, dict):
            return None
        kind = protocol.get("type")
        if not outbound and kind in {"naiveproxy", "anytls"}:
            users = protocol.get("users")
            if not isinstance(users, list) or len(users) != 1 or not isinstance(users[0], dict):
                return None
        if kind not in TLS:
            return None
        kind = "tls-" + kind
    elif outbound and kind in {"ws", "websocket", "xhttp", "shadowtls"}:
        inner = protocol.get("protocol")
        if not isinstance(inner, dict) or inner.get("type") not in {"vless", "vmess", "trojan"}:
            return None
        kind = ("ws" if kind == "websocket" else kind) + "-" + inner["type"]
    elif kind not in (TCP | QUIC if outbound else {"http", "shadowsocks", "tuic", "vmess", "vless", "trojan", "snell"}):
        return None
    if protocol.get("managed_users"):
        return None
    return kind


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


def edit_endpoint(entries: list[dict], change: dict) -> list[dict]:
    result = deepcopy(entries)
    outbound = change["direction"] == "outbound"
    name, kind = change["name"], change["protocol"]
    field = "client_group" if outbound else "name"
    existing = next((e for e in result if e.get(field) == name), None)
    if change["create"] != (existing is None) or existing and endpoint_kind(existing, outbound) != kind:
        raise ValueError("Endpoint changed or unavailable")
    tls = kind.startswith("tls-")
    wrapper, _, base = kind.rpartition("-")
    if (tls and base not in TLS or not wrapper and base not in TCP | QUIC
            or wrapper and not tls and (not outbound or wrapper not in {"ws", "xhttp", "shadowtls"}
                                        or base not in {"vless", "vmess", "trojan"})):
        raise ValueError("Unsupported protocol")
    if existing is None:
        if not outbound and kind in {"hysteria2", "socks"}:
            raise ValueError("Use the dedicated listener editor")
        entry = {"protocol": {"type": base}}
        if outbound:
            result.append({"client_group": name, "client_chain": entry})
        else:
            entry.update(name=name, transport="quic" if base in QUIC else "tcp",
                         rules=[{"conditions": {"any_destination": True}, "action": "allow",
                                 "client_chain": {"protocol": {"type": "direct"}}}])
            result.append(entry)
        if base == "vmess":
            entry["protocol"]["cipher"] = "aes-128-gcm"
        if base in {"shadowsocks", "snell"}:
            entry["protocol"]["cipher"] = "aes-128-gcm"
        if not outbound and (tls or base in QUIC):
            cert, key = change.get("certificate"), change.get("private_key")
            if not cert or not key:
                raise ValueError("Certificate pair required")
            validate_certificate_pair(cert, key)
            pair = {"cert": name + "-cert", "key": name + "-key"}
            result.extend([{"pem": pair["cert"], "data": cert}, {"pem": pair["key"], "data": key}])
            if tls:
                entry["protocol"] = {"type": "tls", "default_target": {**pair, "protocol": entry["protocol"]}}
            else:
                entry["quic_settings"] = pair
        if outbound and wrapper:
            entry["protocol"] = {"type": wrapper, "protocol": entry["protocol"]}
            if wrapper == "xhttp":
                entry["protocol"]["mode"] = "packet-up"
        if base == "naiveproxy":
            parent = entry["protocol"] if outbound else entry["protocol"]["default_target"]
            parent["alpn_protocols"] = ["h2"]
        if not outbound and base in {"anytls", "naiveproxy"}:
            entry["protocol"]["default_target"]["protocol"]["users"] = [{}]
    else:
        entry = existing["client_chain"] if outbound else existing
        if change.get("certificate") or change.get("private_key"):
            raise ValueError("Use certificate rotation")
    if address := change.get("address"):
        _endpoint(address, outbound)
        entry["address"] = address
    if not entry.get("address"):
        raise ValueError("Address required")
    if outbound and base in QUIC and change.get("sni"):
        entry.setdefault("quic_settings", {})["sni_hostname"] = change["sni"]
    protocol = entry["protocol"]
    if tls:
        if outbound:
            if change.get("sni"):
                protocol["sni_hostname"] = change["sni"]
            if not protocol.get("sni_hostname"):
                raise ValueError("TLS server name required")
            protocol = protocol["protocol"]
        else:
            protocol = protocol["default_target"]["protocol"]
    elif wrapper:
        if wrapper == "shadowtls":
            if change.get("wrapper_password"):
                protocol["password"] = change["wrapper_password"]
            if change.get("sni"):
                protocol["sni_hostname"] = change["sni"]
            if not protocol.get("password"):
                raise ValueError("ShadowTLS password required")
        else:
            key = "path" if wrapper == "xhttp" else "matching_path"
            if change.get("path"):
                protocol[key] = change["path"]
            if not protocol.get(key, "").startswith("/"):
                raise ValueError("Expected a path starting with /")
        protocol = protocol["protocol"]
    if change.get("cipher"):
        allowed = {"aes-128-gcm", "aes-256-gcm", "chacha20-ietf-poly1305"} if base == "shadowsocks" else (
            {"any", "aes-128-gcm", "chacha20-poly1305"} if base == "vmess" else set())
        if change["cipher"] not in allowed:
            raise ValueError("Unsupported cipher")
        protocol["cipher"] = change["cipher"]
    if change.get("udp_enabled") is not None:
        if base not in {"shadowsocks", "snell", "vmess", "vless", "socks", "anytls"}:
            raise ValueError("Unsupported UDP option")
        protocol["udp_enabled"] = change["udp_enabled"]
    if not outbound and base in {"anytls", "naiveproxy"}:
        protocol = protocol["users"][0]
    if base in {"vless", "vmess", "tuic"}:
        key = "uuid" if base == "tuic" else "user_id"
        if identity := change.get("uuid"):
            if not UUID(identity).int:
                raise ValueError("Invalid user ID")
            protocol[key] = str(UUID(identity))
        if not protocol.get(key):
            raise ValueError("User ID required")
    if base == "naiveproxy" or (base == "anytls" and not outbound):
        key = "name" if base == "anytls" else "username"
        if change.get("username"):
            protocol[key] = change["username"]
        if not protocol.get(key):
            raise ValueError("User name required")
    if base in {"http", "socks"} and change.get("username"):
        protocol["username"] = change["username"]
    if base not in {"vless", "vmess"}:
        if change.get("password"):
            protocol["password"] = change["password"]
        if base in {"http", "socks"}:
            if bool(protocol.get("username")) != bool(protocol.get("password")):
                raise ValueError("Incomplete credentials")
        elif not protocol.get("password"):
            raise ValueError("Password required")
    return result
