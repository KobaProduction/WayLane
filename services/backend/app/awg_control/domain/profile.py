"""AWG profile limits and peer admission, before engine adapters or SQL."""

import json
from collections.abc import Callable
from ipaddress import ip_network
from typing import Any

from app.awg_control.domain.endpoint import validate_peer_endpoint

_ALLOWED_PROFILE = {
    "engine", "interface_name", "private_key", "listen_port", "address",
    "amnezia", "peers", "public_key", "mtu", "pre_shared_key",
}
_ALLOWED_PEER = {"public_key", "pre_shared_key", "allowed_ips", "persistent_keepalive_interval", "endpoint"}


def _validate_profile_shape(value: dict) -> None:
    if len(json.dumps(value)) > 256_000:
        raise ValueError("AmneziaWG config exceeds 256 KiB")
    if set(value) - _ALLOWED_PROFILE:
        raise ValueError("unsupported AWG Core configuration fields")
    if value.get("engine") not in ("amneziawg", "wireguard"):
        raise ValueError("AWG Core requires an explicit AmneziaWG or plain WireGuard profile")
    if value["engine"] == "wireguard" and value.get("amnezia") is not None:
        raise ValueError("plain WireGuard must not contain obfuscation settings")
    if value.get("pre_shared_key"):
        raise ValueError("AWG pre-shared keys must be assigned per peer")


def _validate_peer_addresses(peer: dict) -> None:
    allowed = peer.get("allowed_ips")
    if not isinstance(allowed, list) or not (1 <= len(allowed) <= 64):
        raise ValueError("AWG peer allowed_ips must contain 1-64 entries")
    for cidr in allowed:
        if not isinstance(cidr, str):
            raise ValueError("AWG peer CIDR must be a string")  # noqa: TRY004 -- input contract
        ip_network(cidr, strict=False)


def _validate_peer(peer: dict, seen: set, validate_key: Callable[[str, str], str]) -> None:
    if not isinstance(peer, dict) or set(peer) - _ALLOWED_PEER:
        raise ValueError("unsupported AWG peer fields")
    public_key = validate_key(peer.get("public_key", ""), "public_key")
    if public_key in seen:
        raise ValueError("duplicate AWG peer public key")
    seen.add(public_key)
    if peer.get("pre_shared_key"):
        validate_key(peer["pre_shared_key"], "pre_shared_key")
    _validate_peer_addresses(peer)
    if "endpoint" in peer:
        validate_peer_endpoint(peer["endpoint"])
        if peer["endpoint"] == "":
            del peer["endpoint"]
    keepalive = peer.get("persistent_keepalive_interval", 0)
    if isinstance(keepalive, bool) or not isinstance(keepalive, int) or not 0 <= keepalive <= 65535:
        raise ValueError("invalid AWG peer keepalive")


def validate_profile(
    value: dict[str, Any] | None, normalize: Callable[[dict], dict], validate_key: Callable[[str, str], str],
) -> dict | None:
    if value is None:
        return None
    _validate_profile_shape(value)
    core = normalize(value)
    if len(core["interface_name"]) > 15 or len(core["address"]) > 16:
        raise ValueError("AWG interface name or address count exceeds engine limit")
    if isinstance(core["listen_port"], bool):
        raise ValueError("AWG listen_port must be an integer")  # noqa: TRY004 -- input contract
    peers = core.get("peers", [])
    if not isinstance(peers, list) or len(peers) > 2048:
        raise ValueError("AWG peers must be a bounded list")
    seen: set[str] = set()
    for peer in peers:
        _validate_peer(peer, seen, validate_key)
    return dict(core)
