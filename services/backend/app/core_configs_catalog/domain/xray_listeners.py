"""Translate supported document listeners without modifying the saved source."""

from . import managed_xhttp_entry
from .reality import native_reality_entry
from .wireguard import editable_wg_listener


def _xhttp(name: str, host: str, port: int, protocol: dict) -> dict:
    path = protocol["path"]
    expected = managed_xhttp_entry(name, host, port, path)["protocol"]
    decryption = protocol["protocol"]["decryption"]
    expected["protocol"]["decryption"] = decryption
    if protocol != expected or not isinstance(decryption, str) or not decryption:
        raise ValueError("Unsupported XHTTP option")
    return {
        "protocol": "vless", "settings": {"decryption": decryption, "clients": []},
        "streamSettings": {"network": "xhttp", "security": "none",
                           "xhttpSettings": {"mode": "packet-up", "path": path}},
    }


def _reality(name: str, host: str, port: int, protocol: dict) -> dict:
    (sni, target), = protocol["reality_targets"].items()
    ids = target["short_ids"]
    if not isinstance(ids, list) or not ids:
        raise ValueError("Missing REALITY short IDs")
    user = target["protocol"].get("user_id")
    for identifier in ids:
        expected = native_reality_entry(name=name, bind_host=host, port=port, sni=sni, destination=target["dest"],
                                        private_key=target["private_key"], short_id=identifier,
                                        managed_users=user is None, vless_user_id=user)
        expected["protocol"]["reality_targets"][sni]["short_ids"] = ids
        if protocol != expected["protocol"]:
            raise ValueError("Unsupported REALITY target")
    clients = [] if user is None else [{"id": user}]
    settings = {"target": target["dest"], "serverNames": [sni], "privateKey": target["private_key"], "shortIds": ids}
    return {
        "protocol": "vless", "settings": {"decryption": "none", "clients": clients},
        "streamSettings": {"network": "tcp", "security": "reality", "realitySettings": settings},
    }


def _tls(protocol: dict, certificate: str | None) -> dict:
    if set(protocol) != {"type", "tls_targets"} or not certificate:
        raise ValueError("A shared TLS certificate is required")
    target, = protocol["tls_targets"].values()
    if set(target) != {"cert", "key", "protocol"}:
        raise ValueError("Unsupported TLS target")
    leaf = target["protocol"]
    if set(leaf) == {"type", "password"} and leaf["type"] == "trojan" and leaf["password"]:
        settings = {"clients": [{"password": leaf["password"]}]}
    elif set(leaf) == {"type", "user_id", "udp_enabled"} and leaf["type"] == "vless" and leaf["udp_enabled"]:
        settings = {"clients": [{"id": leaf["user_id"]}], "decryption": "none"}
    else:
        raise ValueError("Unsupported TLS protocol")
    tls = {"certificates": [{"waylaneTlsPresetId": certificate}]}
    return {"protocol": leaf["type"], "settings": settings,
            "streamSettings": {"network": "tcp", "security": "tls", "tlsSettings": tls}}


def _peer(peer: dict) -> dict:
    if set(peer) - {"public_key", "allowed_ips", "pre_shared_key"} or not peer["allowed_ips"]:
        raise ValueError("Unsupported WireGuard peer")
    result = {"publicKey": peer["public_key"], "allowedIPs": peer["allowed_ips"]}
    if "pre_shared_key" in peer:
        result["preSharedKey"] = peer["pre_shared_key"]
    return result


def _wireguard(entry: dict) -> dict:
    protocol = entry["protocol"]
    allowed = {"type", "traffic", "private_key", "addresses", "mtu", "peers", "amnezia"}
    if not editable_wg_listener(entry) or set(protocol) - allowed or protocol.get("traffic") not in (None, "raw_ip"):
        raise ValueError("Unsupported WireGuard listener")
    peers = [_peer(peer) for peer in protocol["peers"]]
    masks = [address for peer in peers for address in peer["allowedIPs"]]
    if protocol.get("traffic") == "raw_ip" and entry["rules"] != [{"masks": masks, "action": "allow"}]:
        raise ValueError("Unsupported WireGuard policy")
    return {"protocol": "wireguard", "settings": {
        "secretKey": protocol["private_key"], "peers": peers, "address": protocol["addresses"],
        "mtu": protocol["mtu"], "noKernelTun": True,
    }}


def xray_listener(entry: dict, tag: str, certificate: str | None) -> dict:
    if set(entry) - {"name", "address", "transport", "protocol", "rules"}:
        raise ValueError("Unsupported inbound options")
    host, _, raw_port = entry["address"].rpartition(":")
    port = int(raw_port)
    protocol = entry["protocol"]
    kind = protocol["type"]
    if kind == "wireguard":
        fields = _wireguard(entry)
    elif entry.get("transport", "tcp") != "tcp":
        raise ValueError("Unsupported transport")
    elif kind == "xhttp":
        fields = _xhttp(tag, host, port, protocol)
    elif kind == "tls" and "reality_targets" in protocol:
        fields = _reality(tag, host, port, protocol)
    elif kind == "tls":
        fields = _tls(protocol, certificate)
    else:
        raise ValueError("Unsupported protocol")
    return {"tag": tag, "listen": host, "port": port, **fields}
