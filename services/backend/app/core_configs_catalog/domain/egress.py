"""Bounded native BlazeCore egress authoring, preserving protected existing chains.

Only WireGuard/AWG and REALITY/VLESS hops have approved visual DTOs. More
complex engine-specific protocols remain in the original Native JSON editor.
"""

from copy import deepcopy
from ipaddress import ip_address, ip_interface, ip_network

from app.core_configs_catalog.domain import _native_named_members, _operator_listener_name
from app.core_configs_catalog.domain.reality import _client_uuid, _dns, _private_key
from app.core_configs_catalog.domain.wireguard import _amnezia, _key

NATIVE_EGRESS_HOP_TYPES = ("wireguard", "reality")


def _validate_endpoint_host(host: str) -> None:
    bracketed = host.startswith("[") and host.endswith("]")
    candidate = host[1:-1] if bracketed else host
    try:
        ip_address(candidate)
    except ValueError:
        if bracketed:
            raise ValueError("Invalid bracketed endpoint IP") from None
        if all(char.isdigit() or char == "." for char in host):
            raise ValueError("Invalid outgoing endpoint IP") from None
        _dns(host)


def _endpoint(value: str) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= 265 or ":" not in value:
        raise ValueError("Outgoing endpoint must be host:port")
    host, _, raw_port = value.rpartition(":")
    if not raw_port.isascii() or not raw_port.isdigit() or not 1 <= int(raw_port) <= 65535:
        raise ValueError("Outgoing endpoint port must be 1–65535")
    _validate_endpoint_host(host)
    return value


def _validate_wireguard_hop(entry: dict) -> None:
    required = {"protocol", "endpoint", "private_key", "peer_public_key", "address",
                "allowed_ip", "mtu", "keepalive", "amnezia"}
    if set(entry) - {"pre_shared_key"} != required:
        raise ValueError("WireGuard client requires a complete typed hop")
    if not all(isinstance(entry[field], str) for field in ("address", "allowed_ip")):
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


def _new_wireguard_hop(entry: dict) -> dict:
    _validate_wireguard_hop(entry)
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
    return protocol


def _new_reality_hop(entry: dict) -> dict:
    if set(entry) != {"protocol", "endpoint", "public_key", "sni", "user_id"}:
        raise ValueError("REALITY/VLESS client requires a complete typed hop")
    return {
        "type": "reality", "public_key": _private_key(entry["public_key"]),
        "sni_hostname": _dns(entry["sni"]),
        "protocol": {"type": "vless", "user_id": _client_uuid(entry["user_id"])},
    }


def _new_hop(entry: dict, *, name: str | None = None) -> dict:
    if not isinstance(entry, dict):
        raise TypeError("Outgoing hop must be a typed object")
    kind = entry.get("protocol")
    if kind not in NATIVE_EGRESS_HOP_TYPES:
        raise ValueError("Outgoing protocol is not supported by the native visual form")
    address = _endpoint(entry.get("endpoint"))
    protocol = _new_wireguard_hop(entry) if kind == "wireguard" else _new_reality_hop(entry)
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



def _editable_native_egress_chain(
    entries: list[dict], *, group_name: str, path_name: str,
) -> tuple[int, list[dict]]:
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
    index = names.index(path_name)
    candidate = chains[index]
    chain = candidate.get("chain") if isinstance(candidate, dict) else None
    if not isinstance(chain, list) or not 1 <= len(chain) <= 3:
        raise ValueError("Outgoing path requires 1–3 editable native hops")
    return index, chain


def _topology_editable_hops(chain: list[dict], path_name: str) -> None:
    # The visual builder stores a single path label on its first hop. Moving
    # or removing hops must not accidentally change custom native references.
    if not all(isinstance(item, dict) and isinstance(item.get("address"), str)
               and isinstance(item.get("protocol"), dict)
               and item["protocol"].get("type") in NATIVE_EGRESS_HOP_TYPES
               for item in chain):
        raise ValueError("Outgoing topology requires Advanced JSON")
    if chain[0].get("name") != path_name or any("name" in hop for hop in chain[1:]):
        raise ValueError("Outgoing named topology requires Advanced JSON")


def insert_native_egress_hop(
    entries: list[dict], *, group_name: str, path_name: str,
    position: int, hop: dict,
) -> list[dict]:
    """Insert one typed hop without retrieving or rewriting adjacent credentials.

    This is permitted only on simple paths created by the native visual
    adapter; custom named/multi-layered paths stay in Advanced JSON.
    """
    path_index, existing = _editable_native_egress_chain(
        entries, group_name=group_name, path_name=path_name,
    )
    _topology_editable_hops(existing, path_name)
    if len(existing) >= 3:
        raise ValueError("An outgoing visual path allows at most three hops")
    if type(position) is not int or not 0 <= position <= len(existing):
        raise ValueError("Outgoing hop insert position is unavailable")
    created = _new_hop(hop)
    updated = deepcopy(entries)
    group = next(item for item in updated if item.get("client_group") == group_name)
    chain = group["client_chains"][path_index]["chain"]
    chain.insert(position, created)
    if position == 0:
        chain[1].pop("name", None)
        created["name"] = path_name
    return updated


def reorder_native_egress_hop(
    entries: list[dict], *, group_name: str, path_name: str,
    from_index: int, to_index: int,
) -> list[dict]:
    path_index, chain = _editable_native_egress_chain(entries, group_name=group_name, path_name=path_name)
    _topology_editable_hops(chain, path_name)
    if (type(from_index) is not int or type(to_index) is not int
            or not 0 <= from_index < len(chain) or not 0 <= to_index < len(chain)
            or from_index == to_index):
        raise ValueError("Outgoing hop reorder indices must identify distinct existing hops")
    updated = deepcopy(entries)
    target = next(item for item in updated if item.get("client_group") == group_name)
    hops = target["client_chains"][path_index]["chain"]
    previous_first = hops[0]
    moved = hops.pop(from_index)
    hops.insert(to_index, moved)
    if hops[0] is not previous_first:
        previous_first.pop("name", None)
        hops[0]["name"] = path_name
    return updated


def remove_native_egress_hop(
    entries: list[dict], *, group_name: str, path_name: str, hop_index: int,
) -> list[dict]:
    path_index, chain = _editable_native_egress_chain(entries, group_name=group_name, path_name=path_name)
    _topology_editable_hops(chain, path_name)
    if len(chain) <= 1:
        raise ValueError("An outgoing path must retain at least one hop")
    if type(hop_index) is not int or not 0 <= hop_index < len(chain):
        raise ValueError("Outgoing hop position is unavailable")
    updated = deepcopy(entries)
    target = next(item for item in updated if item.get("client_group") == group_name)
    hops = target["client_chains"][path_index]["chain"]
    hops.pop(hop_index)
    if hop_index == 0:
        hops[0]["name"] = path_name
    return updated


def _editable_hop_kind(chain: list[dict], index: int) -> str:
    if type(index) is not int or not 0 <= index < len(chain):
        raise ValueError("Outgoing hop position is unavailable")
    hop = chain[index]
    if (not isinstance(hop, dict) or not isinstance(hop.get("address"), str)
            or not isinstance(hop.get("protocol"), dict)):
        raise TypeError("Outgoing hop requires Advanced JSON")
    kind = hop["protocol"].get("type")
    if kind not in NATIVE_EGRESS_HOP_TYPES:
        raise ValueError("Outgoing hop protocol requires Advanced JSON")
    return kind


def _validate_patch(changes: dict, kind: str) -> None:
    wg_fields = {"private_key", "peer_public_key", "pre_shared_key", "clear_pre_shared_key",
                 "tunnel_address", "allowed_ip", "mtu", "keepalive", "amnezia", "clear_amnezia"}
    reality_fields = {"public_key", "sni", "user_id"}
    allowed = {"endpoint"} | (wg_fields if kind == "wireguard" else reality_fields)
    if changes.keys() - allowed:
        raise ValueError("Selected outgoing hop has incompatible changed fields")
    if any(value is None for value in changes.values()):
        raise ValueError("Use omission, not null, to preserve protected fields")
    if changes.get("clear_pre_shared_key") and "pre_shared_key" in changes:
        raise ValueError("Cannot replace and clear the same WireGuard PSK")
    if changes.get("clear_pre_shared_key") is False:
        raise ValueError("Omit PSK clear flag when no removal is requested")
    if changes.get("clear_amnezia") and "amnezia" in changes:
        raise ValueError("Cannot replace and clear the same AmneziaWG parameters")
    if changes.get("clear_amnezia") is False:
        raise ValueError("Omit AmneziaWG clear flag when no removal is requested")


def _patch_wireguard_keys(protocol: dict, changes: dict) -> None:
    for field in ("private_key", "peer_public_key", "pre_shared_key"):
        if field in changes:
            name = "public_key" if field == "peer_public_key" else field
            protocol[name] = _key(changes[field])
    if changes.get("clear_pre_shared_key"):
        protocol.pop("pre_shared_key", None)
    if "amnezia" in changes:
        protocol["amnezia"] = _amnezia(changes["amnezia"])
    elif changes.get("clear_amnezia"):
        protocol.pop("amnezia", None)


def _wireguard_network_value(value, field: str) -> str:
    if not isinstance(value, str):
        raise TypeError("WireGuard network must use CIDR")
    try:
        canonical = str(ip_interface(value)) if field == "tunnel_address" else str(ip_network(value, strict=True))
    except ValueError:
        raise ValueError("Outgoing WireGuard network must use canonical CIDR") from None
    if canonical != value:
        raise ValueError("Outgoing WireGuard CIDR must be canonical")
    return value


def _patch_wireguard_network(protocol: dict, changes: dict) -> None:
    for field, stored in (("tunnel_address", "addresses"), ("allowed_ip", "allowed_ips")):
        if field not in changes:
            continue
        current = protocol.get(stored)
        if not isinstance(current, list) or len(current) != 1 or not isinstance(current[0], str):
            raise ValueError("Outgoing WireGuard network list requires Advanced JSON")
        protocol[stored] = [_wireguard_network_value(changes[field], field)]


def _patch_wireguard_options(protocol: dict, changes: dict) -> None:
    for field, stored, minimum, maximum in (
        ("mtu", "mtu", 576, 9000), ("keepalive", "persistent_keepalive", 0, 600),
    ):
        if field in changes:
            value = changes[field]
            if type(value) is not int or not minimum <= value <= maximum:
                raise ValueError("Outgoing WireGuard MTU or keepalive is out of range")
            protocol[stored] = value


def _patch_reality_protocol(protocol: dict, changes: dict) -> None:
    child = protocol.get("protocol")
    if (not isinstance(child, dict) or child.get("type") != "vless"
            or not isinstance(child.get("user_id"), str)):
        raise ValueError("Outgoing REALITY hop requires Advanced JSON")
    if "public_key" in changes:
        protocol["public_key"] = _private_key(changes["public_key"])
    if "sni" in changes:
        protocol["sni_hostname"] = _dns(changes["sni"])
    if "user_id" in changes:
        child["user_id"] = _client_uuid(changes["user_id"])


def patch_native_egress_hop(
    entries: list[dict], *, group_name: str, path_name: str, hop_index: int,
    changes: dict,
) -> list[dict]:
    """Patch one existing hop without projecting or replacing untouched native fields."""
    if not isinstance(changes, dict):
        raise TypeError("Outgoing hop patch must contain typed fields")
    if not changes:
        raise ValueError("Outgoing hop requires at least one changed field")
    path_index, chain = _editable_native_egress_chain(entries, group_name=group_name, path_name=path_name)
    kind = _editable_hop_kind(chain, hop_index)
    _validate_patch(changes, kind)
    updated = deepcopy(entries)
    target = next(item for item in updated if item.get("client_group") == group_name)
    replacement = target["client_chains"][path_index]["chain"][hop_index]
    protocol = replacement["protocol"]
    if "endpoint" in changes:
        replacement["address"] = _endpoint(changes["endpoint"])
    if kind == "wireguard":
        _patch_wireguard_keys(protocol, changes)
        _patch_wireguard_network(protocol, changes)
        _patch_wireguard_options(protocol, changes)
    else:
        _patch_reality_protocol(protocol, changes)
    return updated


def change_native_egress_hop_endpoint(
    entries: list[dict], *, group_name: str, path_name: str, hop_index: int, endpoint: str,
) -> list[dict]:
    """Preserve the existing endpoint-only contract through the typed patch."""
    return patch_native_egress_hop(
        entries, group_name=group_name, path_name=path_name,
        hop_index=hop_index, changes={"endpoint": endpoint},
    )
