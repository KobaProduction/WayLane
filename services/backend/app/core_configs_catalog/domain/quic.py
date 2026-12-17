"""Typed Hysteria2 listener edits without exposing named PEM material."""

from collections.abc import Callable


def _supported(entry: dict) -> bool:
    protocol = entry.get("protocol")
    return (entry.get("transport") == "quic" and isinstance(entry.get("name"), str)
            and isinstance(protocol, dict) and protocol.get("type") == "hysteria2"
            and isinstance(entry.get("quic_settings"), dict)
            and isinstance(protocol.get("udp_enabled", True), bool))


def hysteria_summary(entries: list[dict]) -> list[dict]:
    return [{"name": entry["name"], "address": entry["address"],
             "udp_enabled": entry["protocol"].get("udp_enabled", True)}
            for entry in entries if _supported(entry)]


def _new_hysteria(name: str, change: dict, cert: str, key: str, password: str,
                   validate_certificate: Callable[[str, str], object]) -> list[dict]:
    validate_certificate(cert, key)
    cert_id, key_id = f"{name}-cert", f"{name}-key"
    return [{"pem": cert_id, "data": cert}, {"pem": key_id, "data": key}, {
        "name": name, "address": change["address"], "transport": "quic",
        "quic_settings": {"cert": cert_id, "key": key_id, "alpn_protocols": ["h3"]},
        "protocol": {"type": "hysteria2", "password": password, "udp_enabled": change["udp_enabled"]},
        "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                   "client_chain": {"protocol": {"type": "direct"}}}],
    }]


def _patch_hysteria(entries: list[dict], name: str, change: dict, password: str | None) -> list[dict]:
    for index, entry in enumerate(entries):
        if entry.get("name") != name or not _supported(entry):
            continue
        protocol = {**entry["protocol"], "udp_enabled": change["udp_enabled"]}
        if password:
            protocol["password"] = password
        updated = {**entry, "address": change["address"], "protocol": protocol}
        return [*entries[:index], updated, *entries[index + 1:]]
    raise ValueError("Unknown or unsupported Hysteria2 listener")


def edit_hysteria(entries: list[dict], change: dict, *, validate_certificate: Callable[[str, str], object]) -> list[dict]:
    name = change["name"]
    password = change.get("password")
    cert, key = change.get("certificate"), change.get("private_key")
    if change["operation"] == "hysteria2_create":
        if not (cert and key and password):
            raise ValueError("Hysteria2 requires a certificate pair and password")
        return [*entries, *_new_hysteria(name, change, cert, key, password, validate_certificate)]
    if cert or key:
        raise ValueError("Shared PEM entries cannot be overwritten by a listener patch")
    return _patch_hysteria(entries, name, change, password)
