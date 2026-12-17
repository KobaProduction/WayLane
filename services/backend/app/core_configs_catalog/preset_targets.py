"""Secret-free, schema-constrained preset targets for the shared native editor.

Never serialize an actual endpoint, key, credential, TLS material or arbitrary
native object key. Only existing typed field positions are exposed to the UI.
"""

from typing import Any

from app.core_configs_catalog.domain import _native_named_members
from app.core_configs_catalog.preset_overlays import compatible_tls_pair_target, entry_pointer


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


def _endpoint_slots(slots, protocol, base):
    for _ in range(5):
        if not isinstance(protocol, dict):
            return
        for key, field in (("password", "proxy.password"), ("username", "proxy.username"),
                           ("uuid", "proxy.uuid"), ("user_id", "proxy.uuid"), ("sni_hostname", "proxy.sni")):
            _add(slots, protocol, base=base, field=field, key=key)
        if protocol.get("type") in {"anytls", "naiveproxy"}:
            users = protocol.get("users")
            if isinstance(users, list) and len(users) == 1:
                for key in ("password", "username"):
                    _add(slots, users[0], base=base + "/users/0", field="proxy." + key, key=key)
        if isinstance(protocol.get("default_target"), dict):
            base += "/default_target"
            protocol = protocol["default_target"]
        protocol = protocol.get("protocol")
        base += "/protocol"


def public_native_preset_targets(entries: list[dict]) -> list[dict]:
    """Describe supported existing native fields without reading their values to HTTP."""
    targets: list[dict] = []
    for index, entry in enumerate(entries):
        if not isinstance(entry, dict):
            continue
        label: str | None = None
        kind: str | None = None
        for key, candidate in (("name", "listener"), ("client_group", "egress"), ("pem", "pem")):
            if isinstance(entry.get(key), str) and entry[key]:
                label, kind = entry[key], candidate
                break
        if label is None or kind is None:
            continue
        root = entry_pointer(entry)[1:]
        slots: list[dict] = []
        if kind == "listener":
            protocol = entry.get("protocol")
            if isinstance(protocol, dict):
                protocol_name = protocol.get("type")
                base = f"/{root}/protocol"
                _endpoint_slots(slots, protocol, base)
                if protocol_name == "tls":
                    for target_kind in ("tls_targets", "sni_targets"):
                        target_map = protocol.get(target_kind)
                        if not isinstance(target_map, dict) or len(target_map) > 16:
                            continue
                        for target_index, (hostname, target) in enumerate(sorted(target_map.items())):
                            # Only the numeric position, never the dynamic SNI key,
                            # is serialized in the HTTP response.
                            pointer = f"{base}/{target_kind}/{target_index}"
                            if not isinstance(hostname, str) or not isinstance(target, dict):
                                continue
                            if not compatible_tls_pair_target(entries, pointer):
                                continue
                            slots.append({
                                "pointer": pointer, "field": "tls.certificate_pair", "shape": "object",
                                "path_name": None, "hop_index": None,
                                "target_index": target_index, "target_kind": "tls",
                            })
                    reality_map = protocol.get("reality_targets")
                    if isinstance(reality_map, dict) and len(reality_map) <= 16:
                        for target_index, (hostname, target) in enumerate(sorted(reality_map.items())):
                            if not isinstance(hostname, str) or not isinstance(target, dict):
                                continue
                            base_target = f"{base}/reality_targets/{target_index}"
                            for key, field in (("private_key", "reality.private_key"),
                                               ("dest", "reality.dest"),
                                               ("short_ids", "reality.short_ids")):
                                _add(slots, target, base=base_target, field=field, key=key)
                                if slots and slots[-1]["pointer"] == f"{base_target}/{key}":
                                    slots[-1]["target_kind"] = "reality"
                                    slots[-1]["target_index"] = target_index
                elif protocol_name == "wireguard":
                    _add(slots, protocol, base=base, field="wg.private_key", key="private_key")
                    _add_array_first(slots, protocol, base=base, field="wg.address", key="addresses")
                    _add(slots, protocol, base=base, field="wg.mtu", key="mtu")
                    peers = protocol.get("peers")
                    if isinstance(peers, list):
                        for peer_index, peer in enumerate(peers[:32]):
                            peer_base = f"{base}/peers/{peer_index}"
                            _add(slots, peer, base=peer_base, field="wg.peer_public_key",
                                 key="public_key", peer_index=peer_index)
                            _add(slots, peer, base=peer_base, field="wg.pre_shared_key",
                                 key="pre_shared_key", peer_index=peer_index)
                            _add_array_first(slots, peer, base=peer_base, field="wg.allowed_ip",
                                             key="allowed_ips", peer_index=peer_index)
        elif kind == "pem":
            _add(slots, entry, base=f"/{root}", field="pem.data", key="data")
        elif kind == "egress":
            leaf = entry.get("client_chain")
            if root.startswith("outbounds/") and isinstance(leaf, dict) and "address" in leaf:
                _add(slots, {"server": leaf["address"]}, base="/" + root, field="egress.endpoint", key="server")
                _endpoint_slots(slots, leaf.get("protocol"), "/" + root + "/protocol")
            paths = entry.get("client_chains")
            names = _native_named_members(entry)
            if isinstance(paths, list) and len(paths) == len(names):
                for path_index, path in enumerate(paths[:16]):
                    chain = path.get("chain") if isinstance(path, dict) else None
                    if not isinstance(chain, list) or not 1 <= len(chain) <= 3:
                        continue
                    path_name = names[path_index]
                    for hop_index, hop in enumerate(chain):
                        if not isinstance(hop, dict) or not isinstance(hop.get("protocol"), dict):
                            continue
                        protocol = hop["protocol"]
                        if protocol.get("type") not in {"wireguard", "reality"}:
                            continue
                        base = f"/{root}/client_chains/{path_index}/chain/{hop_index}"
                        options = {"base": base, "path_name": path_name, "hop_index": hop_index}
                        _add(slots, hop, field="egress.endpoint", key="address", **options)
                        options["base"] = f"{base}/protocol"
                        if protocol["type"] == "wireguard":
                            for key, field in (("private_key", "wg.private_key"),
                                               ("public_key", "wg.peer_public_key"),
                                               ("pre_shared_key", "wg.pre_shared_key"),
                                               ("mtu", "wg.mtu"),
                                               ("persistent_keepalive", "wg.keepalive"),
                                               ("amnezia", "wg.amnezia")):
                                _add(slots, protocol, field=field, key=key, **options)
                            for key, field in (("addresses", "wg.address"),
                                               ("allowed_ips", "wg.allowed_ip")):
                                _add_array_first(slots, protocol, field=field, key=key, **options)
                        else:
                            _add(slots, protocol, field="reality.public_key", key="public_key", **options)
                            _add(slots, protocol, field="reality.sni", key="sni_hostname", **options)
                            inner = protocol.get("protocol")
                            if isinstance(inner, dict) and inner.get("type") == "vless":
                                _add(slots, inner, base=f"{options['base']}/protocol",
                                     field="reality.user_id", key="user_id",
                                     path_name=path_name, hop_index=hop_index)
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
