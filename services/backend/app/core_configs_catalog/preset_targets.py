"""Secret-free, schema-constrained preset targets for the shared native editor.

Never serialize an actual endpoint, key, credential, TLS material or arbitrary
native object key. Only existing typed field positions are exposed to the UI.
"""

from typing import Any

from app.core_configs_catalog.domain import _native_named_members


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
         path_name: str | None = None, hop_index: int | None = None) -> None:
    if not isinstance(parent, dict) or key not in parent:
        return
    value = parent[key]
    if value is None:
        return
    slots.append({
        "pointer": f"{base}/{key}", "field": field, "shape": _shape(value),
        "path_name": path_name, "hop_index": hop_index,
    })


def _add_array_first(slots: list[dict], parent: Any, *, base: str, field: str,
                     key: str, path_name: str | None = None,
                     hop_index: int | None = None) -> None:
    if not isinstance(parent, dict):
        return
    values = parent.get(key)
    if isinstance(values, list) and len(values) == 1 and values[0] is not None:
        slots.append({
            "pointer": f"{base}/{key}/0", "field": field, "shape": _shape(values[0]),
            "path_name": path_name, "hop_index": hop_index,
        })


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
        root = str(index)
        slots: list[dict] = []
        if kind == "listener":
            protocol = entry.get("protocol")
            if isinstance(protocol, dict):
                protocol_name = protocol.get("type")
                base = f"/{root}/protocol"
                if protocol_name in {"mixed", "socks"}:
                    _add(slots, protocol, base=base, field="proxy.password", key="password")
                    _add(slots, protocol, base=base, field="proxy.username", key="username")
                elif protocol_name == "wireguard":
                    _add(slots, protocol, base=base, field="wg.private_key", key="private_key")
                    _add_array_first(slots, protocol, base=base, field="wg.address", key="addresses")
                    _add(slots, protocol, base=base, field="wg.mtu", key="mtu")
                    peers = protocol.get("peers")
                    if isinstance(peers, list):
                        for peer_index, peer in enumerate(peers[:32]):
                            peer_base = f"{base}/peers/{peer_index}"
                            _add(slots, peer, base=peer_base, field="wg.peer_public_key", key="public_key")
                            _add(slots, peer, base=peer_base, field="wg.pre_shared_key", key="pre_shared_key")
                            _add_array_first(slots, peer, base=peer_base, field="wg.allowed_ip", key="allowed_ips")
        elif kind == "pem":
            _add(slots, entry, base=f"/{root}", field="pem.data", key="data")
        elif kind == "egress":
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
        targets.append({"index": index, "name": label, "kind": kind, "slots": slots})
    return targets
