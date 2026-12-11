"""Bounded native BlazeCore egress authoring, preserving protected existing chains.

Only WireGuard/AWG and REALITY/VLESS hops have approved visual DTOs. More
complex engine-specific protocols remain in the original Native JSON editor.
"""

from copy import deepcopy
from ipaddress import ip_address, ip_interface, ip_network

from app.core_configs_catalog.domain import _native_named_members, _operator_listener_name
from app.core_configs_catalog.reality import _client_uuid, _dns, _private_key
from app.core_configs_catalog.wireguard import _amnezia, _key

NATIVE_EGRESS_HOP_TYPES = ("wireguard", "reality")


def _endpoint(value: str) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= 265 or ":" not in value:
        raise ValueError("Outgoing endpoint must be host:port")
    host, _, raw_port = value.rpartition(":")
    if not raw_port.isascii() or not raw_port.isdigit() or not 1 <= int(raw_port) <= 65535:
        raise ValueError("Outgoing endpoint port must be 1–65535")
    if host.startswith("[") and host.endswith("]"):
        try:
            ip_address(host[1:-1])
        except ValueError:
            raise ValueError("Invalid bracketed endpoint IP") from None
    else:
        if all(char.isdigit() or char == "." for char in host):
            try:
                ip_address(host)
            except ValueError:
                raise ValueError("Invalid outgoing endpoint IP") from None
        else:
            try:
                ip_address(host)
            except ValueError:
                _dns(host)
    return value


def _new_hop(entry: dict, *, name: str | None = None) -> dict:
    if not isinstance(entry, dict):
        raise TypeError("Outgoing hop must be a typed object")
    kind = entry.get("protocol")
    if kind not in NATIVE_EGRESS_HOP_TYPES:
        raise ValueError("Outgoing protocol is not supported by the native visual form")
    address = _endpoint(entry.get("endpoint"))
    if kind == "wireguard":
        required = {"protocol", "endpoint", "private_key", "peer_public_key", "address",
                    "allowed_ip", "mtu", "keepalive", "amnezia"}
        if set(entry) - {"pre_shared_key"} != required:
            raise ValueError("WireGuard client requires a complete typed hop")
        if not isinstance(entry["address"], str) or not isinstance(entry["allowed_ip"], str):
            raise ValueError("WireGuard egress address must use CIDR")
        try:
            tunnel = ip_interface(entry["address"])
            route = ip_network(entry["allowed_ip"], strict=True)
        except ValueError:
            raise ValueError("WireGuard egress tunnel/AllowedIPs must use CIDR") from None
        if str(tunnel) != entry["address"] or str(route) != entry["allowed_ip"]:
            raise ValueError("WireGuard egress CIDR must be canonical")
        if type(entry["mtu"]) is not int or not 576 <= entry["mtu"] <= 9000:
            raise ValueError("WireGuard egress MTU must be 576–9000")
        if type(entry["keepalive"]) is not int or not 0 <= entry["keepalive"] <= 600:
            raise ValueError("WireGuard keepalive must be 0–600 seconds")
        protocol = {
            "type": "wireguard", "traffic": "raw_ip",
            "private_key": _key(entry["private_key"]),
            "public_key": _key(entry["peer_public_key"]),
            "addresses": [entry["address"]],
            "allowed_ips": [entry["allowed_ip"]],
            "mtu": entry["mtu"], "persistent_keepalive": entry["keepalive"],
        }
        if entry.get("pre_shared_key") is not None:
            protocol["pre_shared_key"] = _key(entry["pre_shared_key"])
        if entry["amnezia"] is not None:
            protocol["amnezia"] = _amnezia(entry["amnezia"])
    else:
        required = {"protocol", "endpoint", "public_key", "sni", "user_id"}
        if set(entry) != required:
            raise ValueError("REALITY/VLESS client requires a complete typed hop")
        protocol = {
            "type": "reality", "public_key": _private_key(entry["public_key"]),
            "sni_hostname": _dns(entry["sni"]),
            "protocol": {"type": "vless", "user_id": _client_uuid(entry["user_id"])},
        }
    result = {"address": address, "protocol": protocol}
    if name is not None:
        _operator_listener_name(name)
        result["name"] = name
    return result


def native_egress_path(path_name: str, hops: list[dict]) -> dict:
    if not isinstance(hops, list) or not 1 <= len(hops) <= 3:
        raise ValueError("A visual egress path requires 1–3 ordered native hops")
    _operator_listener_name(path_name)
    return {"chain": [_new_hop(hop, name=path_name if index == 0 else None)
                      for index, hop in enumerate(hops)]}


def create_native_egress_group(entries: list[dict], *, name: str, path_name: str,
                               hops: list[dict]) -> list[dict]:
    _operator_listener_name(name)
    group = {"client_group": name, "type": "round-robin",
             "client_chains": [native_egress_path(path_name, hops)]}
    return deepcopy(entries) + [group]


def append_native_egress_path(entries: list[dict], *, group_name: str,
                              path_name: str, hops: list[dict]) -> list[dict]:
    matches = [entry for entry in entries if entry.get("client_group") == group_name]
    if len(matches) != 1:
        raise ValueError("Outgoing native client group does not exist")
    group = matches[0]
    chains = group.get("client_chains")
    if (group.get("type", "round-robin") not in {"round-robin", "selector"}
            or not isinstance(chains, list) or not 1 <= len(chains) < 16
            or len(_native_named_members(group)) != len(chains)):
        raise ValueError("Native client group requires Advanced JSON for this policy")
    if path_name in _native_named_members(group):
        raise ValueError("Outgoing path name already exists")
    updated = deepcopy(entries)
    target = next(item for item in updated if item.get("client_group") == group_name)
    target["client_chains"].append(native_egress_path(path_name, hops))
    return updated


def remove_native_egress_path(entries: list[dict], *, group_name: str,
                              path_name: str) -> list[dict]:
    matches = [entry for entry in entries if entry.get("client_group") == group_name]
    if len(matches) != 1:
        raise ValueError("Outgoing native client group does not exist")
    group = matches[0]
    chains = group.get("client_chains")
    if (group.get("type", "round-robin") not in {"round-robin", "selector"}
            or not isinstance(chains, list) or len(chains) <= 1
            or len(_native_named_members(group)) != len(chains)):
        raise ValueError("Outgoing group must retain at least one editable path")
    if group.get("default") == path_name:
        raise ValueError("Select another default path before removing this one")
    names = _native_named_members(group)
    if names.count(path_name) != 1:
        raise ValueError("Selected outgoing path does not exist")
    updated = deepcopy(entries)
    target = next(item for item in updated if item.get("client_group") == group_name)
    target["client_chains"].pop(names.index(path_name))
    return updated


def change_native_egress_hop_endpoint(
    entries: list[dict], *, group_name: str, path_name: str, hop_index: int, endpoint: str,
) -> list[dict]:
    """Change only the remote endpoint of one existing WG/REALITY hop.

    This is a write-only patch: all private keys, protocol attributes, other
    hops, selector defaults and routing links remain untouched.
    """
    address = _endpoint(endpoint)
    matches = [item for item in entries if isinstance(item, dict) and item.get("client_group") == group_name]
    if len(matches) != 1:
        raise ValueError("Outgoing native client group is not uniquely available")
    group = matches[0]
    chains = group.get("client_chains")
    names = _native_named_members(group)
    if (group.get("type", "round-robin") not in {"round-robin", "selector"}
            or not isinstance(chains, list) or not 1 <= len(chains) <= 16
            or len(names) != len(chains) or names.count(path_name) != 1):
        raise ValueError("Outgoing path requires Advanced JSON for this policy")
    path_index = names.index(path_name)
    chain = chains[path_index].get("chain")
    if (not isinstance(chain, list) or not 1 <= len(chain) <= 3
            or type(hop_index) is not int or not 0 <= hop_index < len(chain)):
        raise ValueError("Outgoing hop position is unavailable")
    hop = chain[hop_index]
    if (not isinstance(hop, dict) or not isinstance(hop.get("address"), str)
            or not isinstance(hop.get("protocol"), dict)
            or hop["protocol"].get("type") not in NATIVE_EGRESS_HOP_TYPES):
        raise ValueError("Outgoing hop requires Advanced JSON")
    updated = deepcopy(entries)
    changed_group = next(item for item in updated if item.get("client_group") == group_name)
    changed_group["client_chains"][path_index]["chain"][hop_index]["address"] = address
    return updated
