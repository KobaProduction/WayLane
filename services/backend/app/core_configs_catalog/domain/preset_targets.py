"""Secret-free, schema-constrained preset targets for the shared native editor.

Never serialize an actual endpoint, key, credential, TLS material or arbitrary
native object key. Only existing typed field positions are exposed to the UI.
"""

from typing import Any

from app.core_configs_catalog.domain import _native_named_members
from app.core_configs_catalog.domain.owner_pointer import compatible_tls_pair_target, entry_pointer


def _shape(value: Any) -> str:
    if isinstance(value, str):
        return "string"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float)):
        return "number"
    if isinstance(value, dict):
        return "object"
    if isinstance(value, list):
        return "array"
    return "null"


def _add(slots: list[dict], parent: Any, *, base: str, field: str, key: str,
         path_name: str | None = None, hop_index: int | None = None,
         peer_index: int | None = None) -> None:
    if not isinstance(parent, dict) or key not in parent:
        return
    value = parent[key]
    if value is None:
        return
    slots.append({
        "pointer": f"{base}/{key}", "field": field, "shape": _shape(value),
        "path_name": path_name, "hop_index": hop_index,
        **({"peer_index": peer_index} if peer_index is not None else {}),
    })


def _add_array_first(slots: list[dict], parent: Any, *, base: str, field: str,
                     key: str, path_name: str | None = None,
                     hop_index: int | None = None, peer_index: int | None = None) -> None:
    if not isinstance(parent, dict):
        return
    values = parent.get(key)
    if isinstance(values, list) and len(values) == 1 and values[0] is not None:
        slots.append({
            "pointer": f"{base}/{key}/0", "field": field, "shape": _shape(values[0]),
            "path_name": path_name, "hop_index": hop_index,
            **({"peer_index": peer_index} if peer_index is not None else {}),
        })


def _named_user_slots(slots, protocol, base):
    if protocol.get("type") not in {"anytls", "naiveproxy"}:
        return
    users = protocol.get("users")
    if isinstance(users, list) and len(users) == 1:
        for key in ("password", "username"):
            _add(slots, users[0], base=base + "/users/0", field="proxy." + key, key=key)


def _endpoint_slots(slots, protocol, base):
    for _ in range(5):
        if not isinstance(protocol, dict):
            return
        for key, field in (("password", "proxy.password"), ("username", "proxy.username"),
                           ("uuid", "proxy.uuid"), ("user_id", "proxy.uuid"), ("sni_hostname", "proxy.sni")):
            _add(slots, protocol, base=base, field=field, key=key)
        _named_user_slots(slots, protocol, base)
        if isinstance(protocol.get("default_target"), dict):
            base += "/default_target"
            protocol = protocol["default_target"]
        protocol = protocol.get("protocol")
        base += "/protocol"


def _target_positions(protocol, field):
    target_map = protocol.get(field)
    if isinstance(target_map, dict) and len(target_map) <= 16:
        for index, (hostname, target) in enumerate(sorted(target_map.items())):
            if isinstance(hostname, str) and isinstance(target, dict):
                yield index, target


def _tls_certificate_slots(slots, protocol, base, entries):
    for target_kind in ("tls_targets", "sni_targets"):
        for target_index, _ in _target_positions(protocol, target_kind):
            # Public positions, never the dynamic SNI key.
            pointer = f"{base}/{target_kind}/{target_index}"
            if compatible_tls_pair_target(entries, pointer):
                slots.append({
                    "pointer": pointer, "field": "tls.certificate_pair", "shape": "object",
                    "path_name": None, "hop_index": None,
                    "target_index": target_index, "target_kind": "tls",
                })


def _reality_target_slots(slots, protocol, base):
    for target_index, target in _target_positions(protocol, "reality_targets"):
        base_target = f"{base}/reality_targets/{target_index}"
        _portable_reality_slot(slots, target, base_target, target_index)
        for key, field in (("private_key", "reality.private_key"), ("dest", "reality.dest"),
                           ("short_ids", "reality.short_ids")):
            _add(slots, target, base=base_target, field=field, key=key)
            if slots and slots[-1]["pointer"] == f"{base_target}/{key}":
                slots[-1]["target_kind"] = "reality"
                slots[-1]["target_index"] = target_index


def _portable_reality_slot(slots, target, pointer, index):
    protocol = target.get("protocol")
    if isinstance(protocol, dict) and protocol.get("type") == "vless":
        slots.append({"pointer": pointer, "field": "reality.material", "shape": "object",
                      "path_name": None, "hop_index": None, "target_index": index, "target_kind": "reality",
                      "portable_only": True})


def _wireguard_listener_slots(slots, protocol, base):
    _add(slots, protocol, base=base, field="wg.private_key", key="private_key")
    _add_array_first(slots, protocol, base=base, field="wg.address", key="addresses")
    _add(slots, protocol, base=base, field="wg.mtu", key="mtu")
    peers = protocol.get("peers")
    if isinstance(peers, list):
        for peer_index, peer in enumerate(peers[:32]):
            peer_base = f"{base}/peers/{peer_index}"
            _add(slots, peer, base=peer_base, field="wg.peer_public_key", key="public_key", peer_index=peer_index)
            _add(slots, peer, base=peer_base, field="wg.pre_shared_key", key="pre_shared_key", peer_index=peer_index)
            _add_array_first(slots, peer, base=peer_base, field="wg.allowed_ip", key="allowed_ips", peer_index=peer_index)


def _listener_slots(slots, entry, root, entries):
    protocol = entry.get("protocol")
    if not isinstance(protocol, dict):
        return
    protocol_name = protocol.get("type")
    base = f"/{root}/protocol"
    _portable_listener_slots(slots, entry, root, protocol)
    _endpoint_slots(slots, protocol, base)
    if protocol_name in {"mixed", "socks", "http"}:
        for index, account in enumerate(protocol.get("users", [])):
            for field in ("username", "password"):
                _add(slots, account, base=f"{base}/users/{index}", field="proxy." + field, key=field)
    if protocol_name == "tls":
        _tls_certificate_slots(slots, protocol, base, entries)
        _reality_target_slots(slots, protocol, base)
    elif protocol_name == "wireguard":
        _wireguard_listener_slots(slots, protocol, base)


def portable_routing_target(value: object) -> bool:
    if not isinstance(value, list) or not value or not all(isinstance(rule, dict) for rule in value):
        return False
    return (value[-1].get("conditions") == {"any_destination": True}
            and all(rule.get("conditions") != {"any_destination": True} for rule in value[:-1]))


def _portable_listener_slots(slots, entry, root, protocol):
    from app.core_configs_catalog.domain import editable_managed_xhttp

    base = f"/{root}"
    if editable_managed_xhttp(entry):
        _add_portable_slot(slots, protocol["protocol"], base + "/protocol/protocol", "vless.decryption", "decryption")
    if portable_routing_target(entry.get("rules")):
        _add(slots, entry, base=base, field="routing.rules", key="rules")


def _add_portable_slot(slots, parent, base, field, key):
    before = len(slots)
    _add(slots, parent, base=base, field=field, key=key)
    if len(slots) > before:
        slots[-1]["portable_only"] = True


def _wireguard_hop_slots(slots, protocol, options):
    for key, field in (("private_key", "wg.private_key"), ("public_key", "wg.peer_public_key"),
                       ("pre_shared_key", "wg.pre_shared_key"), ("mtu", "wg.mtu"),
                       ("persistent_keepalive", "wg.keepalive"), ("amnezia", "wg.amnezia")):
        _add(slots, protocol, field=field, key=key, **options)
    for key, field in (("addresses", "wg.address"), ("allowed_ips", "wg.allowed_ip")):
        _add_array_first(slots, protocol, field=field, key=key, **options)


def _reality_hop_slots(slots, protocol, options):
    _add(slots, protocol, field="reality.public_key", key="public_key", **options)
    _add(slots, protocol, field="reality.sni", key="sni_hostname", **options)
    inner = protocol.get("protocol")
    if isinstance(inner, dict) and inner.get("type") == "vless":
        inner_options = {**options, "base": f"{options['base']}/protocol"}
        _add(slots, inner, field="reality.user_id", key="user_id", **inner_options)


def _path_hop_slots(slots, hop, base, path_name, hop_index):
    if not isinstance(hop, dict) or not isinstance(hop.get("protocol"), dict):
        return
    protocol = hop["protocol"]
    if protocol.get("type") not in {"wireguard", "reality"}:
        return
    options = {"base": base, "path_name": path_name, "hop_index": hop_index}
    _add(slots, hop, field="egress.endpoint", key="address", **options)
    options["base"] = f"{base}/protocol"
    if protocol["type"] == "wireguard":
        _wireguard_hop_slots(slots, protocol, options)
    else:
        _reality_hop_slots(slots, protocol, options)


def _egress_slots(slots, entry, root):
    leaf = entry.get("client_chain")
    if root.startswith("outbounds/") and isinstance(leaf, dict) and "address" in leaf:
        _add(slots, {"server": leaf["address"]}, base="/" + root, field="egress.endpoint", key="server")
        _endpoint_slots(slots, leaf.get("protocol"), "/" + root + "/protocol")
    paths = entry.get("client_chains")
    names = _native_named_members(entry)
    if not isinstance(paths, list) or len(paths) != len(names):
        return
    for path_index, path in enumerate(paths[:16]):
        chain = path.get("chain") if isinstance(path, dict) else None
        if not isinstance(chain, list) or not 1 <= len(chain) <= 3:
            continue
        for hop_index, hop in enumerate(chain):
            base = f"/{root}/client_chains/{path_index}/chain/{hop_index}"
            _path_hop_slots(slots, hop, base, names[path_index], hop_index)


def _target_name_kind(entry):
    if isinstance(entry, dict):
        for key, candidate in (("name", "listener"), ("client_group", "egress"), ("pem", "pem")):
            if isinstance(entry.get(key), str) and entry[key]:
                return entry[key], candidate
    return None, None


def public_native_preset_targets(entries: list[dict]) -> list[dict]:
    """Describe supported existing native fields without reading their values to HTTP."""
    targets: list[dict] = []
    for index, entry in enumerate(entries):
        label, kind = _target_name_kind(entry)
        if label is None or kind is None:
            continue
        root = entry_pointer(entry)[1:]
        slots: list[dict] = []
        if kind == "listener":
            _listener_slots(slots, entry, root, entries)
        elif kind == "pem":
            _add(slots, entry, base=f"/{root}", field="pem.data", key="data")
        elif kind == "egress":
            _egress_slots(slots, entry, root)
        targets.append({"index": index, "pointer": "/" + root, "name": label, "kind": kind, "slots": slots})
    return targets


def public_native_tls_listener_targets(entries: list[dict]) -> list[dict]:
    """Only TLS listener identities and bindable target counts, never SNI or PEM."""
    targets = {entry["index"]: entry for entry in public_native_preset_targets(entries)}
    result = []
    for index, entry in enumerate(entries):
        if not isinstance(entry, dict) or not isinstance(entry.get("name"), str):
            continue
        protocol = entry.get("protocol")
        if not isinstance(protocol, dict) or protocol.get("type") != "tls":
            continue
        count = sum(len(protocol.get(field)) for field in ("tls_targets", "sni_targets")
                    if isinstance(protocol.get(field), dict))
        if count == 0:
            continue
        slots = targets.get(index, {}).get("slots", [])
        bindable = sum(slot.get("field") == "tls.certificate_pair" for slot in slots)
        result.append({"name": entry["name"], "target_count": count,
                       "bindable_count": bindable})
    return result
