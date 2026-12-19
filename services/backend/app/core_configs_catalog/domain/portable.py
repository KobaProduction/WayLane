"""Compile the shared, credential-free portion of the editor document for Xray."""

import re

from . import managed_xhttp_entry

_DIRECT = {"protocol": {"type": "direct"}}
_ANY = {"any_destination": True}
_TAG = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}")


def _tag(value: str) -> str:
    if not isinstance(value, str) or not _TAG.fullmatch(value):
        raise ValueError("Invalid portable tag")
    return value


def _destination(rules: list, direct: set[str]) -> str:
    if rules == [{"action": "block", "conditions": _ANY}]:
        return "block"
    if not isinstance(rules, list) or len(rules) != 1:
        raise ValueError("Unsupported routing policy")
    rule = dict(rules[0])
    target = rule.pop("client_chain", "direct")
    if rule != {"action": "allow", "conditions": _ANY}:
        raise ValueError("Unsupported routing conditions")
    if target == _DIRECT:
        return "direct"
    if isinstance(target, str) and target in direct:
        return target
    raise ValueError("Unsupported outbound")


def _listener(entry: dict) -> dict:
    name = _tag(entry["name"])
    host, _, raw_port = entry["address"].rpartition(":")
    port = int(raw_port)
    path = entry["protocol"]["path"]
    expected = managed_xhttp_entry(name, host, port, path)
    expected.pop("rules")
    if entry != expected or entry["protocol"]["protocol"]["managed_users"] is not True:
        raise ValueError("Unsupported inbound")
    return {
        "tag": name, "listen": host, "port": port, "protocol": "vless",
        "settings": {"decryption": "none", "clients": []},
        "streamSettings": {"network": "xhttp", "security": "none",
                           "xhttpSettings": {"mode": "packet-up", "path": path}},
    }


def _outbounds(entries: list[dict]) -> set[str]:
    names = {"direct"}
    for entry in entries:
        if "client_group" not in entry:
            continue
        name = _tag(entry["client_group"])
        if entry != {"client_group": name, "client_chain": _DIRECT} or name == "block":
            raise ValueError("Unsupported outbound")
        names.add(name)
    return names


def compile_xray(entries: list[dict], *, limit: int) -> dict:
    """Reject the entire document if an option cannot be represented without loss."""
    direct = _outbounds(entries)
    inbounds, routes = [], []
    for item in entries:
        if "client_group" in item:
            continue
        entry = dict(item)
        target = _destination(entry.pop("rules"), direct) if "rules" in entry else "direct"
        listener = _listener(entry)
        inbounds.append(listener)
        routes.append({"type": "field", "network": "tcp", "inboundTag": [listener["tag"]], "outboundTag": target})
    if not 1 <= len(inbounds) <= limit or len({item["tag"] for item in inbounds}) != len(inbounds):
        raise ValueError("Invalid number of listeners")
    outbounds = [{"tag": "block", "protocol": "blackhole"}]
    outbounds.extend({"tag": name, "protocol": "freedom"} for name in sorted(direct))
    return {"inbounds": inbounds, "outbounds": outbounds, "routing": {"rules": routes}}
