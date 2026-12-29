"""Framework-independent saved Core document invariants."""

import re
from copy import deepcopy
from dataclasses import dataclass
from ipaddress import IPv4Address, ip_address, ip_network
from typing import Any
from urllib.parse import urlsplit

from app.core_configs_catalog.domain.anti_dpi import is_managed_automatic_rule
from app.core_configs_catalog.domain.routing_rules import blocked_fallback


@dataclass(frozen=True)
class SavedConfigSummary:
    id: str
    name: str
    revision: int
    native_summary: dict[str, Any]


class SavedConfigurationError(ValueError):
    """An expected snapshot or revision precondition failed."""


class SavedRevisionConflict(SavedConfigurationError):
    """The stored configuration revision changed since the draft was loaded."""


def configuration_name(value: str) -> str:
    name = value.strip()
    if not name or len(name) > 128 or any(ord(char) < 32 for char in name):
        raise ValueError("Configuration name must be 1–128 printable characters")
    return name


def _operator_listener_name(name: str) -> None:
    if (not name or len(name) > 128 or name.startswith("waylane-")
            or name.strip() != name or any(ord(char) < 33 or ord(char) == 127 for char in name)):
        raise ValueError("Invalid native listener name")


def local_proxy_entry(name: str, kind: str, port: int, username: str, password: str) -> dict:
    """Construct an authenticated loopback listener with egress blocked until routed."""
    if kind not in {"mixed", "socks"}:
        raise ValueError("Unsupported local proxy protocol")
    _operator_listener_name(name)
    if not (1024 <= port <= 65535):
        raise ValueError("Invalid local listener port")
    if not 1 <= len(username.encode()) <= 255 or not 1 <= len(password.encode()) <= 255:
        raise ValueError("Local proxy credentials must contain 1–255 bytes")
    return {
        "name": name, "address": f"127.0.0.1:{port}", "transport": "tcp",
        "protocol": {"type": kind, "username": username, "password": password, "udp_enabled": False},
        "rules": [blocked_fallback()],
    }


def _patch_proxy_credentials(protocol: dict, username: str | None, password: str | None) -> None:
    if username is not None:
        protocol["username"] = username
    if password is not None:
        protocol["password"] = password
    if not 1 <= len(protocol["username"].encode()) <= 255 or not 1 <= len(protocol["password"].encode()) <= 255:
        raise ValueError("Credentials must be 1-255 bytes")


def _patch_proxy_port(target: dict, port: int | None) -> None:
    if port is not None:
        if not 1024 <= port <= 65535:
            raise ValueError("Local proxy port must be 1024-65535")
        host, _ = target["address"].rsplit(":", 1)
        target["address"] = f"{host}:{port}"


def update_local_proxy_entry(
    entries: list[dict], *, name: str, username: str | None,
    password: str | None, port: int | None = None,
) -> list[dict]:
    """Patch one owned Mixed/SOCKS listener without exposing its stored credentials."""
    matches = [
        index for index, entry in enumerate(entries)
        if isinstance(entry, dict) and entry.get("name") == name
        and isinstance(entry.get("protocol"), dict)
        and entry["protocol"].get("type") in {"mixed", "socks"}
    ]
    if len(matches) != 1:
        raise ValueError("Local proxy entry not found")
    changed = deepcopy(entries)
    target = changed[matches[0]]
    protocol = target["protocol"]
    _patch_proxy_port(target, port)
    _patch_proxy_credentials(protocol, username, password)
    return changed


def public_local_proxies(entries: list[dict]) -> list[dict]:
    """Authorized editor projection, never return credential material."""
    result = []
    for entry in entries:
        protocol = entry.get("protocol")
        if not isinstance(protocol, dict) or protocol.get("type") not in {"mixed", "socks"}:
            continue
        result.append({
            "name": entry["name"], "kind": protocol["type"], "address": entry["address"],
            "has_credentials": bool(protocol.get("username") and protocol.get("password")),
        })
    return result


_PRIVATE_IPV4 = tuple(ip_network(cidr) for cidr in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8",
))


def managed_xhttp_fields(bind_host: str, port: int, path: str) -> tuple[str, str]:
    """Keep the typed XHTTP listener private and use an unambiguous HTTP path."""
    try:
        ip = ip_address(bind_host)
    except ValueError:
        raise ValueError("XHTTP bind address must be a literal private IPv4 address") from None
    if not isinstance(ip, IPv4Address) or not any(ip in prefix for prefix in _PRIVATE_IPV4):
        raise ValueError("XHTTP must bind to loopback or RFC1918 private IPv4")
    if not 1024 <= port <= 65535:
        raise ValueError("XHTTP listener port must be 1024–65535")
    if (not path.startswith("/") or len(path) > 256 or "//" in path
            or any(ord(char) <= 32 or ord(char) >= 127 or char in "?#" for char in path)):
        raise ValueError("XHTTP path must be a printable absolute HTTP path")
    return f"{ip}:{port}", path


MANAGED_TAG_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$"
RESERVED_TAG_PREFIXES = ("waylane-", "wl-inline-")


def new_managed_tag(name: str) -> str:
    """Only newly created listeners need portable tags. Existing names identify saved references."""
    if not re.fullmatch(MANAGED_TAG_PATTERN, name) or name.startswith(RESERVED_TAG_PREFIXES):
        raise ValueError("Invalid managed inbound tag name")
    return name


def managed_xhttp_entry(name: str, bind_host: str, port: int, path: str) -> dict:
    """Create a private packet-up VLESS listener; public TLS ingress is separate."""
    new_managed_tag(name)
    address, validated_path = managed_xhttp_fields(bind_host, port, path)
    return {
        "name": name, "address": address, "transport": "tcp",
        "protocol": {
            "type": "xhttp", "path": validated_path, "mode": "packet-up",
            "protocol": {"type": "vless", "managed_users": True,
                         "decryption": "none", "udp_enabled": False},
        },
        "rules": [blocked_fallback()],
    }


def editable_managed_xhttp(entry: dict) -> bool:
    """Only TCP packet-up VLESS with managed users belongs in this typed form."""
    protocol = entry.get("protocol")
    if entry.get("transport", "tcp") != "tcp" or not isinstance(protocol, dict):
        return False
    inner = protocol.get("protocol")
    return (protocol.get("type") == "xhttp" and protocol.get("mode") == "packet-up"
            and isinstance(inner, dict) and inner.get("type") == "vless"
            and inner.get("managed_users") is True)


def update_managed_xhttp_entry(
    entries: list[dict], *, name: str, bind_host: str, port: int, path: str,
) -> list[dict]:
    """Patch the safe bind/path fields while preserving native VLESS extensions."""
    matches = [
        index for index, entry in enumerate(entries)
        if isinstance(entry, dict) and entry.get("name") == name and editable_managed_xhttp(entry)
    ]
    if len(matches) != 1:
        raise ValueError("Managed XHTTP listener not found")
    address, validated_path = managed_xhttp_fields(bind_host, port, path)
    changed = deepcopy(entries)
    changed[matches[0]]["address"] = address
    changed[matches[0]]["protocol"]["path"] = validated_path
    return changed


def public_managed_xhttp(entries: list[dict]) -> list[dict]:
    """Non-secret editor projection; keep private VLESS decryption write-only."""
    result = []
    for entry in entries:
        if not editable_managed_xhttp(entry):
            continue
        protocol = entry["protocol"]
        inner = protocol["protocol"]
        address = entry.get("address", "")
        try:
            bind_host, port = address.rsplit(":", 1)
            if not isinstance(ip_address(bind_host), IPv4Address):
                continue
        except (ValueError, AttributeError):
            continue
        result.append({
            "name": entry["name"], "bind_host": bind_host, "port": int(port),
            "path": protocol.get("path", ""),
            "has_private_decryption": inner.get("decryption", "none") != "none",
        })
    return result


def _native_egress_protocols(value: Any, depth: int = 0) -> set[str]:
    """Expose protocol labels, never addresses, keys or chain contents."""
    if depth > 8:
        return set()
    if isinstance(value, list):
        return set().union(*(_native_egress_protocols(child, depth + 1) for child in value)) if value else set()
    if not isinstance(value, dict):
        return set()
    if isinstance(value.get("type"), str):
        kind = value["type"]
        result = {kind} if kind in {"wireguard", "reality", "vless", "xhttp", "socks", "http", "tls",
                                    "trojan", "hysteria2", "shadowsocks", "direct", "vmess", "tuic"} else set()
        return result | _native_egress_protocols(value.get("protocol"), depth + 1)
    protocol = value.get("protocol")
    if isinstance(protocol, dict):
        return _native_egress_protocols(protocol, depth + 1)
    result: set[str] = set()
    for key in ("chain", "client_chain", "client_chains", "pool"):
        if key in value:
            result |= _native_egress_protocols(value[key], depth + 1)
    return result


def _native_route_rule(entry: dict) -> dict | None:
    """Only rebind a single fallback, leaving the tunnel's local block intact."""
    from app.core_configs_catalog.domain.wireguard import default_tunnel_rules

    rules = entry.get("rules")
    if isinstance(rules, list) and len(rules) == 2 and rules[0] == default_tunnel_rules()[0]:
        rules = rules[1:]
    if not isinstance(rules, list) or len(rules) != 1 or not isinstance(rules[0], dict):
        return None
    rule = rules[0]
    if rule == blocked_fallback():
        return rule
    if rule.get("action") != "allow" or "client_chains" in rule:
        return None
    conditions = rule.get("conditions")
    if not (isinstance(conditions, dict) and conditions == {"any_destination": True}) \
            and "mask" not in rule and "masks" not in rule:
        return None
    route = rule.get("client_chain")
    if route is None or isinstance(route, str) or route == {"protocol": {"type": "direct"}}:
        return rule
    return None


def _native_named_members(entry: dict) -> list[str]:
    """Project only operator-given member names, never endpoint/credential fields."""
    chains = entry.get("client_chains")
    if not isinstance(chains, list):
        return []
    names = []
    for child in chains[:16]:
        if not isinstance(child, dict):
            continue
        label = child.get("name")
        if not isinstance(label, str):
            route = child.get("chain")
            if isinstance(route, list) and route and isinstance(route[0], dict):
                label = route[0].get("name")
        if isinstance(label, str) and label and label not in names:
            names.append(label)
    return names


def _native_protocol_layers(protocol: Any, depth: int = 0) -> list[str]:
    """Follow protocol wrapping order without publishing any option values."""
    if not isinstance(protocol, dict) or depth > 7:
        return []
    kind = protocol.get("type")
    layers = [kind] if isinstance(kind, str) else []
    return layers + _native_protocol_layers(protocol.get("protocol"), depth + 1)


def _public_egress_path(route: list[dict], member: str) -> dict:
    from .wireguard import public_hop_amnezia

    amnezia = public_hop_amnezia(route)
    return {
        "member": member,
        "hops": [_native_protocol_layers(item.get("protocol")) for item in route],
        **({"amnezia": amnezia} if amnezia else {}),
    }


def _native_public_group_paths(entry: dict) -> list[dict]:
    """Project actual ordered candidate chains, not an alphabetic set of protocols."""
    candidates = entry.get("client_chains")
    if not isinstance(candidates, list):
        return []
    result = []
    for index, candidate in enumerate(candidates[:16]):
        if not isinstance(candidate, dict) or not isinstance(candidate.get("chain"), list):
            continue
        route = candidate["chain"][:12]
        if not route or not all(isinstance(item, dict) for item in route):
            continue
        first = route[0]
        member = candidate.get("name") or first.get("name")
        if not isinstance(member, str) or not member:
            member = f"Path {index + 1}"
        result.append(_public_egress_path(route, member))
    return result


def _native_managed_auto_route(entry: dict) -> bool:
    """Recognize an editor-managed Auto Anti-DPI route without exposing rules."""
    rules = entry.get("rules")
    if not isinstance(rules, list) or len(rules) != 2 or not is_managed_automatic_rule(rules[0]):
        return False
    fallback = rules[1]
    if not isinstance(fallback, dict) or _native_route_rule({"rules": [fallback]}) is None:
        return False
    return fallback.get("client_chain") in ({"protocol": {"type": "direct"}}, "direct")


def _public_egress_group(entry: dict) -> dict:
    from app.core_configs_catalog.domain.endpoints import endpoint_kind

    kind = endpoint_kind(entry, True)
    return {
        "name": entry["client_group"],
        **({"endpoint": kind} if kind else {}),
        "strategy": "anti-dpi Direct" if "anti_dpi" in entry else entry.get("type", "round-robin"),
        "protocols": ["direct"] if "anti_dpi" in entry
                     else sorted(_native_egress_protocols(entry.get("client_chains", entry.get("client_chain")))),
        "default": entry.get("default") if isinstance(entry.get("default"), str) else None,
        "probe_configured": entry.get("type") == "url-test" and isinstance(entry.get("url"), str),
        "members": _native_named_members(entry),
        "editable_policy": isinstance(entry.get("client_chains"), list)
                           and entry.get("type", "round-robin") in {"selector", "round-robin", "url-test"},
        "paths": _native_public_group_paths(entry),
    }


def _public_route_mode(entry: dict, rule, chain) -> str:
    if rule and rule["action"] == "block":
        return "block"
    return ("group" if isinstance(chain, str) else
            "unassigned" if rule is not None and chain is None else
            "direct" if rule is not None else
            "anti-dpi-auto" if _native_managed_auto_route(entry) else "custom")


def _public_inbound_route(entry: dict, group_names: set[str]) -> dict:
    protocol = entry.get("protocol")
    rule = _native_route_rule(entry)
    chain = rule.get("client_chain") if rule is not None else None
    if chain == "direct":
        chain = {"protocol": {"type": "direct"}}
    mode = _public_route_mode(entry, rule, chain)
    return {
        "name": entry["name"],
        "protocol": protocol.get("type", "unknown") if isinstance(protocol, dict) else "unknown",
        "editable": rule is not None,
        "mode": mode,
        **({"policy": entry["routing"]} if "routing" in entry else {}),
        "group_name": chain if isinstance(chain, str) else None,
        "missing_group": isinstance(chain, str) and chain not in group_names,
    }


def public_native_routes(entries: list[dict]) -> dict:
    """Build a credential-free routing topology."""
    from app.core_configs_catalog.domain.paths import path_inventory
    from app.core_configs_catalog.domain.policies import inventory

    groups = [_public_egress_group(entry) for entry in entries
              if isinstance(entry, dict) and isinstance(entry.get("client_group"), str)]
    group_names = {group["name"] for group in groups}
    group_names.update(next((e["document_sections"].get("chains", {}) for e in entries if "document_sections" in e), {}))
    inbounds = [_public_inbound_route(entry, group_names) for entry in entries
                if isinstance(entry, dict) and isinstance(entry.get("name"), str)]
    paths = path_inventory(entries)
    return {"groups": groups, "inbounds": inbounds, "policies": inventory(entries),
            **({"paths": paths} if paths else {})}


def linked_native_route(entries: list[dict], inbound_name: str,
                        mode: str, group_name: str | None) -> list[dict]:
    """Rebind one supported rule, preserving all other native entries and secrets."""
    if mode not in {"block", "direct", "group"}:
        raise ValueError("Unsupported native routing destination")
    if mode != "group" and group_name is not None:
        raise ValueError("Built-in route cannot refer to a client group")
    if mode == "group" and (not isinstance(group_name, str) or not group_name):
        raise ValueError("A saved egress group is required")
    targets = [entry for entry in entries if entry.get("name") == inbound_name]
    if len(targets) != 1 or _native_route_rule(targets[0]) is None:
        raise ValueError("Native inbound has no editable fallback")
    if mode == "group" and not any(entry.get("client_group") == group_name
                                   or group_name in entry.get("document_sections", {}).get("chains", {})
                                   for entry in entries):
        raise ValueError("Selected egress group does not exist in this document")
    changed = deepcopy(entries)
    rule = next(entry for entry in changed if entry.get("name") == inbound_name)["rules"][-1]
    _set_destination(rule, mode, group_name)
    return changed


def _set_destination(rule: dict, mode: str, group_name: str | None) -> None:
    if mode == "block":
        if rule.get("conditions") != {"any_destination": True}:
            raise ValueError("Cannot block a legacy source mask")
        rule.pop("client_chain", None)
        rule["action"] = "block"
        return
    rule["action"] = "allow"
    rule["client_chain"] = group_name if mode == "group" else {"protocol": {"type": "direct"}}


def _valid_probe_dns_name(hostname: str) -> bool:
    return hostname.isascii() and all(
        label and len(label) <= 63 and label[0].isalnum()
        and label[-1].isalnum() and all(char.isalnum() or char == '-' for char in label)
        for label in hostname.split(".")
    )


def _public_probe_host(hostname: str) -> bool:
    try:
        ip = ip_address(hostname)
    except ValueError:
        return hostname != "localhost" and "." in hostname
    return ip.is_global


def _validate_probe_uri(uri) -> None:
    if not isinstance(uri, str) or not 1 <= len(uri) <= 256:
        raise ValueError("URL-test target must be an HTTPS URL of at most 256 characters")
    try:
        parsed = urlsplit(uri)
        hostname = parsed.hostname
        port = parsed.port
        if (parsed.scheme != "https" or not hostname or parsed.username or parsed.password
                or parsed.fragment or port not in {None, 443}
                or not _valid_probe_dns_name(hostname) or not _public_probe_host(hostname)):
            raise ValueError
    except (ValueError, TypeError):
        raise ValueError("URL-test requires a public HTTPS probe without credentials") from None


def _native_url_test_options(value: dict | None, existing: dict | None = None) -> dict:
    if not isinstance(value, dict) or set(value) != {"url", "interval", "timeout", "tolerance", "lazy"}:
        raise ValueError("URL-test requires native probe settings")
    # Omissions retain current settings without projecting the private stored URL.
    merged = {key: value[key] if value[key] is not None else (existing or {}).get(key)
              for key in ("url", "interval", "timeout", "tolerance", "lazy")}
    _validate_probe_uri(merged["url"])
    bounds = {"interval": (5, 3600), "timeout": (100, 60000), "tolerance": (0, 10000)}
    if any(type(merged[key]) is not int or not low <= merged[key] <= high
           for key, (low, high) in bounds.items()) or type(merged["lazy"]) is not bool:
        raise ValueError("URL-test interval/timeout/tolerance/lazy settings are invalid")
    return merged


def _group_policy_options(group: dict, strategy: str, default: str | None, probe: dict | None) -> dict:
    members = _native_named_members(group)
    if strategy == "selector":
        if not members or not isinstance(default, str) or default not in members:
            raise ValueError("Selector default must match an existing named chain")
        if probe is not None:
            raise ValueError("Selector cannot contain URL-test settings")
    elif default is not None:
        raise ValueError("Only selector groups have a named default")
    if strategy == "url-test":
        if len(members) < 2:
            raise ValueError("URL-test needs at least two named client paths")
        return _native_url_test_options(
            probe, group if group.get("type") == "url-test" else None,
        )
    elif probe is not None:
        raise ValueError("Only URL-test groups may include probe settings")
    return {}


def change_native_group_policy(entries: list[dict], name: str,
                               strategy: str, default: str | None,
                               probe: dict | None = None) -> list[dict]:
    """Change native selector/round-robin/URL-test policy without touching chain secrets."""
    if strategy not in {"round-robin", "selector", "url-test"}:
        raise ValueError("Unsupported editable native group strategy")
    matches = [entry for entry in entries if entry.get("client_group") == name]
    if len(matches) != 1 or matches[0].get("type", "round-robin") not in {"round-robin", "selector", "url-test"}:
        raise ValueError("Native client group is not editable with the policy selector")
    options = _group_policy_options(matches[0], strategy, default, probe)
    result = deepcopy(entries)
    target = next(item for item in result if item.get("client_group") == name)
    target["type"] = strategy
    target.pop("default", None)
    target.pop("probe", None)
    for key in ("url", "interval", "timeout", "tolerance", "lazy"):
        target.pop(key, None)
    if strategy == "selector":
        target["default"] = default
    elif strategy == "url-test":
        target.update(options)
    return result


def _reject_native_unresolved_tokens(value: Any) -> None:
    """Native write paths must never persist an unexpanded template as a secret."""
    if isinstance(value, str) and value.startswith("REPLACE_WITH_"):
        raise ValueError("Replace example credentials and keys before saving")
    if isinstance(value, str) and ("%preset:" in value or "%{preset:" in value):
        raise ValueError("Native reference expansion is not available for saved document writes")
    if isinstance(value, dict):
        for item in value.values():
            _reject_native_unresolved_tokens(item)
    elif isinstance(value, list):
        for item in value:
            _reject_native_unresolved_tokens(item)


def append_native_operator_entries(entries: list[dict], additions: list[dict]) -> list[dict]:
    """Append operator-owned native blocks without reading existing secrets in UI."""
    if not additions or len(additions) > 3 or any(not isinstance(item, dict) for item in additions):
        raise ValueError("Import 1–3 native entries at a time")
    _reject_native_unresolved_tokens(additions)
    return deepcopy(entries) + deepcopy(additions)


def _native_chain_references(value: Any, identity: str) -> bool:
    """Detect named native routing references before removing their owner.

    This is deliberately conservative for nested custom rules, and does not
    assume a simple `allow` condition or expose custom rule contents to UI.
    """
    if isinstance(value, list):
        return any(_native_chain_references(child, identity) for child in value)
    if not isinstance(value, dict):
        return False
    for key, child in value.items():
        if key in {"client_chain", "client_chains", "chain", "pool"} and (
            child == identity or isinstance(child, list) and identity in child
        ):
            return True
        if isinstance(child, (dict, list)) and _native_chain_references(child, identity):
            return True
    return False


def _binding_users(entry: dict, bindings) -> list:
    from app.core_configs_catalog.domain.owner_pointer import entry_pointer

    prefix = entry_pointer(entry)
    result = []
    for binding in bindings:
        pointer = binding.get("target_pointer") or ""
        if pointer == prefix or pointer.startswith(prefix + "/"):
            result.append({"kind": "binding", "name": binding.get("block_name") or binding["name"]})
    return result


def _shared_policy_users(sections, name):
    for section in ("routing", "rule_sets"):
        for policy, value in sections.get(section, {}).items():
            actions = [item["action"] for item in value.get("rules", []) if isinstance(item, dict)]
            if any(action.get("target") == name for action in [*actions, value.get("default", {})]):
                yield {"kind": section, "name": policy}


def _named_route_users(entries, sections, name):
    for owner in entries:
        label = owner.get("name") or owner.get("client_group")
        if label and label != name and _native_chain_references(owner, name):
            yield {"kind": "listener" if "name" in owner else "group", "name": label}
    yield from _shared_policy_users(sections, name)
    for chain, value in sections.get("chains", {}).items():
        if _native_chain_references(value, name):
            yield {"kind": "chain", "name": chain}


def dependency_index(entries: list[dict], bindings, publications) -> dict:
    """Return owner names only. Never include a match, address or credential."""
    sections = next((e["document_sections"] for e in entries if "document_sections" in e), {})
    dependencies = {}
    for entry in entries:
        name = entry.get("name") or entry.get("client_group")
        if not name:
            continue
        uses = _binding_users(entry, bindings)
        if "name" not in entry:
            uses.extend(_named_route_users(entries, sections, name))
        elif any(item.name == name for item in publications):
            uses.append({"kind": "publication", "name": name})
        if uses:
            dependencies[name] = uses
    return dependencies


def remove_native_operator_entry(entries: list[dict], *, kind: str, name: str) -> list[dict]:
    """Remove one named listener/group without changing adjacent sealed entries.

    This is an explicit document edit, not a Node action. A group that is
    referenced from any listener or other native entry must be unlinked first.
    Preexisting protected overlays/publications are checked by the writer.
    """
    if kind not in {"listener", "group"} or not isinstance(name, str) or not name:
        raise ValueError("Select a named native listener or egress group")
    key = "name" if kind == "listener" else "client_group"
    matches = [index for index, entry in enumerate(entries)
               if isinstance(entry, dict) and entry.get(key) == name and
               ("client_group" not in entry if kind == "listener" else "name" not in entry)]
    if len(matches) != 1:
        raise ValueError("Selected native entry does not exist or is ambiguous")
    if kind == "group" and any(
        _native_chain_references(entry, name)
        for index, entry in enumerate(entries) if index != matches[0]
    ):
        raise ValueError("Reassign inbound routing references before removing this group")
    changed = deepcopy(entries)
    changed.pop(matches[0])
    return changed


def replace_native_operator_entry(entries: list[dict], *, kind: str,
                                  name: str, replacement: dict) -> list[dict]:
    """Explicit full replacement, never patching private keys from a redacted draft.

    The operator must supply every required field again; the same logical
    listener/client-group identity is preserved for inbound routing references.
    """
    if kind not in {"listener", "group"} or not isinstance(replacement, dict):
        raise ValueError("Expected an explicit supported native entry replacement")
    key = "name" if kind == "listener" else "client_group"
    other = "client_group" if kind == "listener" else "name"
    if replacement.get(key) != name or other in replacement:
        raise ValueError("Replacement entry must preserve its native identity and kind")
    matches = [index for index, value in enumerate(entries) if value.get(key) == name]
    if len(matches) != 1:
        raise ValueError("Selected native entry does not exist or is ambiguous")
    _reject_native_unresolved_tokens(replacement)
    changed = deepcopy(entries)
    changed[matches[0]] = deepcopy(replacement)
    return changed
