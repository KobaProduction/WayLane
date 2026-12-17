"""DNS scopes and write-only resolver addresses for JSON v1."""

import re
from copy import deepcopy
from ipaddress import ip_address
from typing import Any
from urllib.parse import urlsplit


def _valid_dns_name(host: str) -> bool:
    if len(host) > 253 or "." not in host or host.rsplit(".", 1)[-1].isdigit():
        return False
    return all(
        0 < len(label) <= 63 and label[0] != "-" and label[-1] != "-"
        and label.isascii() and label.replace("-", "").isalnum()
        for label in host.split(".")
    )


def _dns_server(value: str) -> str:
    if value == "system" or isinstance(value, str) and re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,62}", value):
        return value
    if not isinstance(value, str) or not 1 <= len(value) <= 512 or any(c.isspace() for c in value):
        raise ValueError("Invalid DNS URL")
    uri = urlsplit(value)
    if (uri.scheme not in {"udp", "tcp", "tls", "https", "h3"} or not uri.hostname
            or uri.username is not None or uri.password is not None or uri.fragment or uri.query
            or (uri.path and uri.scheme not in {"https", "h3"}) or uri.port == 0
            or uri.netloc.endswith(":") or "%" in uri.hostname):
        raise ValueError("Unsupported DNS URL")
    try:
        ip_address(uri.hostname)
    except ValueError:
        if not _valid_dns_name(uri.hostname):
            raise ValueError("Invalid DNS server name") from None
    return value


def _editable_dns(value: Any) -> bool:
    return (isinstance(value, dict) and set(value) == {"servers"}
            and isinstance(value["servers"], list)
            and 1 <= len(value["servers"]) <= 16
            and all(isinstance(item, str) for item in value["servers"])
            and len(set(value["servers"])) == len(value["servers"])
            and all(_is_valid_dns_server(item) for item in value["servers"]))


def _is_valid_dns_server(value: str) -> bool:
    try:
        _dns_server(value)
        return True
    except ValueError:
        return False


def public_listener_dns(entries: list[dict]) -> list[dict]:
    """Expose native listener identity/count only, never resolver addresses."""
    result = []
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("name"), str):
            continue
        protocol = entry.get("protocol")
        if not isinstance(protocol, dict) or not isinstance(protocol.get("type"), str):
            continue
        present = "dns" in entry
        editable = not present or _editable_dns(entry["dns"])
        result.append({
            "name": entry["name"],
            "protocol": protocol["type"],
            "configured": present,
            "server_count": len(entry["dns"]["servers"]) if present and editable else None,
            "editable": editable,
        })
    return result


def update_listener_dns(entries: list[dict], name: str, servers: list[str] | None) -> list[dict]:
    """Replace/remove only supported DNS mapping; never coerce unknown native data."""
    matches = [
        index for index, entry in enumerate(entries)
        if isinstance(entry, dict) and entry.get("name") == name
        and isinstance(entry.get("protocol"), dict)
    ]
    if len(matches) != 1:
        raise ValueError("Named BlazeCore listener was not found or is ambiguous")
    original = entries[matches[0]]
    if "dns" in original and not _editable_dns(original["dns"]):
        raise ValueError("Imported DNS configuration contains unsupported fields; replace the whole native entry")
    if servers is not None:
        if not 1 <= len(servers) <= 16 or len(set(servers)) != len(servers):
            raise ValueError("DNS requires 1–16 distinct servers")
        validated = [_dns_server(value) for value in servers]
    changed = deepcopy(entries)
    if servers is None:
        changed[matches[0]].pop("dns", None)
    else:
        changed[matches[0]]["dns"] = {"servers": validated}
    return changed

def _dns_root(entries: list[dict]) -> dict:
    return next((e["document_sections"].get("dns", {}) for e in entries if "document_sections" in e), {})


def _dns_group_names(resolver: Any):
    if not isinstance(resolver, dict):
        return
    servers = resolver.get("servers", [])
    for item in servers if isinstance(servers, list) else [servers]:
        if isinstance(item, str) and item != "system" and "://" not in item:
            yield item


def _visit_resolver(resolver: Any, path: set, groups: dict, visited: set) -> None:
    for name in _dns_group_names(resolver):
        if name not in groups or name in path:
            raise ValueError("Missing or circular DNS group")
        if name not in visited:
            _visit_resolver(groups[name], path | {name}, groups, visited)
            visited.add(name)


def _validate_group(name: str, group: Any) -> None:
    if not isinstance(group, dict) or name == "system" or not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,62}", name):
        raise ValueError("Invalid DNS group")


def validate_dns_references(entries: list[dict]) -> None:
    root = _dns_root(entries)
    groups = root.get("groups", {})
    if not isinstance(groups, dict) or len(groups) > 32:
        raise ValueError("Invalid DNS group registry")
    visited = set()
    for name, group in groups.items():
        _validate_group(name, group)
        _visit_resolver(group, {name}, groups, visited)
    _visit_resolver(root.get("default"), set(), groups, visited)
    for entry in entries:
        _visit_resolver(entry.get("dns"), set(), groups, visited)


def public_dns_scopes(entries: list[dict]) -> list[dict]:
    root = _dns_root(entries)
    result = []
    for name, value in [("", root.get("default")), *root.get("groups", {}).items()]:
        editable = value is None or _editable_dns(value)
        result.append({"name": name, "protocol": "group" if name else "default",
                       "configured": value is not None, "editable": editable,
                       "server_count": len(value["servers"]) if value and editable else None})
    return result


def _dns_scope_owner(entries: list[dict]) -> dict:
    owner = next((entry for entry in entries if "document_sections" in entry), None)
    if owner is None:
        owner = {"document_sections": {}}
        entries.append(owner)
    return owner


def _change_dns_collection(collection: dict, key: str, change: dict) -> None:
    if key in collection and not _editable_dns(collection[key]):
        raise ValueError("Unsupported DNS options")
    if change["operation"] == "scope_dns_remove":
        if key not in collection:
            raise ValueError("Unknown DNS scope")
        del collection[key]
        return
    servers = change["servers"]
    if not 1 <= len(servers) <= 16 or len(set(servers)) != len(servers):
        raise ValueError("Invalid DNS servers")
    collection[key] = {"servers": [_dns_server(value) for value in servers]}


def edit_dns_scope(entries: list[dict], change: dict) -> list[dict]:
    result = deepcopy(entries)
    owner = _dns_scope_owner(result)
    sections = owner["document_sections"]
    root = sections.setdefault("dns", {})
    name = change["name"]
    collection = root.setdefault("groups", {}) if name else root
    _change_dns_collection(collection, name or "default", change)
    if not root.get("groups"):
        root.pop("groups", None)
    if not root:
        sections.pop("dns")
    if not sections:
        result.remove(owner)
    return result
