"""Project the shared document for Xray. Never fall back to direct for unsupported routing."""

import re
from dataclasses import dataclass, field

from .routing_rules import blocked_fallback
from .xray_listeners import xray_listener

_DIRECT = {"protocol": {"type": "direct"}}
_ANY = {"any_destination": True}
_TAG = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}")


def _tag(value: str) -> str:
    if not isinstance(value, str) or not _TAG.fullmatch(value):
        raise ValueError("Invalid portable tag")
    return value


def _destination(rule: dict, direct: set[str]) -> str:
    if rule == {"action": "block", "conditions": _ANY}:
        return "block"
    rule = dict(rule)
    target = rule.pop("client_chain", "direct")
    if rule != {"action": "allow", "conditions": _ANY}:
        raise ValueError("Unsupported routing conditions")
    if target == _DIRECT:
        return "direct"
    if isinstance(target, str) and target in direct:
        return target
    raise ValueError("Unsupported outbound")


_INVALID = (ValueError, KeyError, TypeError, AttributeError, IndexError)


@dataclass(frozen=True)
class XrayProjection:
    config: dict | None = field(repr=False)
    warnings: tuple[dict[str, str], ...] = ()


def _blocked_networks(values: list) -> list[str]:
    from ipaddress import ip_network

    if not isinstance(values, list) or not values or not all(isinstance(item, str) for item in values):
        raise ValueError("Invalid address ranges")
    return [str(ip_network(value)) for value in values]


def _route(tag: str, rule: dict, direct: set[str], network: str, *, last: bool) -> dict:
    item = dict(rule)
    conditions = item.pop("conditions")
    result = {"type": "field", "network": network, "inboundTag": [tag]}
    if not last:
        if set(conditions) == {"ip_cidr"} and item == {"action": "block"}:
            result["ip"] = _blocked_networks(conditions["ip_cidr"])
        else:
            domains = conditions["domain"]
            if set(conditions) != {"domain"} or not isinstance(domains, list) or not domains:
                raise ValueError("Unsupported routing conditions")
            result["domain"] = ["full:" + domain for domain in domains]
    elif conditions != _ANY:
        raise ValueError("Missing fallback")
    result["outboundTag"] = _destination({**item, "conditions": _ANY}, direct)
    return result


def _routes(entry: dict, inbound: dict, direct: set[str]) -> list[dict]:
    network = "tcp" if inbound.get("streamSettings", {}).get("network") == "xhttp" else "tcp,udp"
    rules = entry.get("rules", [blocked_fallback()])
    if inbound["protocol"] == "wireguard" and entry["protocol"].get("traffic") == "raw_ip":
        rules = [{"conditions": _ANY, "action": "allow"}]
    if not isinstance(rules, list) or not rules:
        raise ValueError("Empty policy")
    return [_route(inbound["tag"], rule, direct, network, last=i == len(rules) - 1)
            for i, rule in enumerate(rules)]


def _outbounds(entries: list[dict], warnings: list[dict]) -> set[str]:
    names = {"direct"}
    for entry in entries:
        if "client_group" not in entry:
            continue
        name = entry["client_group"]
        if not isinstance(name, str) or not _TAG.fullmatch(name):
            warnings.append({"code": "outbound", "name": name if isinstance(name, str) else ""})
            continue
        if set(entry) == {"client_group", "client_chain"} and entry["client_chain"] in (_DIRECT, "direct") and name != "block":
            names.add(name)
        else:
            names.discard(name)
            warnings.append({"code": "outbound", "name": name})
    return names


def _append(entry, direct, certificates, inbounds, routes, warnings):
    name = entry["name"] if isinstance(entry["name"], str) else ""
    try:
        listener = xray_listener(entry, _tag(name), certificates.get(name))
    except _INVALID:
        warnings.append({"code": "inbound", "name": name})
        return
    try:
        rules = _routes(entry, listener, direct)
    except _INVALID:
        warnings.append({"code": "routing", "name": name})
        return
    if "amnezia" in entry["protocol"]:
        warnings.append({"code": "amnezia", "name": name})
    inbounds.append(listener)
    routes.extend(rules)


def project_xray(entries: list[dict], *, limit: int, certificates: dict[str, str] | None = None) -> XrayProjection:
    warnings = []
    direct = _outbounds(entries, warnings)
    inbounds, routes = [], []
    for entry in entries:
        if "name" in entry:
            _append(entry, direct, certificates or {}, inbounds, routes, warnings)
        elif "client_group" not in entry:
            warnings.append({"code": "settings", "name": ""})
    if not inbounds:
        return XrayProjection(None, tuple(warnings))
    if len(inbounds) > limit or len({item["tag"] for item in inbounds}) != len(inbounds):
        raise ValueError("Invalid number of listeners")
    outbounds = [{"tag": "block", "protocol": "blackhole"}]
    outbounds.extend({"tag": name, "protocol": "freedom"} for name in sorted(direct))
    config = {"inbounds": inbounds, "outbounds": outbounds, "routing": {"rules": routes}}
    return XrayProjection(config, tuple(warnings))
