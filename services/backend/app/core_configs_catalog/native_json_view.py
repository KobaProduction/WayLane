"""Guarded JSON editing for encrypted native BlazeCore documents.

The browser receives only an allowlisted structural projection, with opaque
path/revision-bound markers for existing protected fields. Unknown native
fields are not serialized into the public projection and always survive writes.
No free-form input is interpreted as an expansion of a secret placeholder.
"""

import base64
import hashlib
import hmac
import json
import os
import re
from copy import deepcopy
from ipaddress import ip_interface, ip_network
from typing import Any

from app.core_configs_catalog.domain import managed_xhttp_fields
from app.core_configs_catalog.egress import _endpoint
from app.core_configs_catalog.preset_overlays import entry_pointer
from app.core_configs_catalog.reality import _client_uuid, _destination, _dns, _private_key
from app.core_configs_catalog.wireguard import _amnezia, _key
from app.node_blazecore_native import MAX_NATIVE_BYTES

MARKER = "$waylane_protected"
# These keys are data-schema names, never names inferred from stored secrets.
_VISIBLE = frozenset({
    "name", "client_group", "pem", "type", "transport", "traffic", "default", "version",
    "udp_enabled", "vision", "max_time_diff", "mtu", "persistent_keepalive", "interval", "timeout", "tolerance",
    "lazy", "path",
})
# Dynamic SNI-keyed maps are rendered as position-indexed target records; the
# hostname itself is never sent as a JSON key or a field value.
_TARGET_MAPS = frozenset({"reality_targets", "tls_targets", "sni_targets"})
_CHILD_OBJECTS = frozenset({"protocol", "amnezia", "default_tls_target", "default_target"})
_CHILD_ARRAYS = frozenset({"users", "peers", "client_chains", "chain", "addresses", "allowed_ips",
                            "short_ids", "alpn_protocols", "client_ca_certs"})
_MASKED_SCALARS = frozenset({
    "address", "private_key", "public_key", "pre_shared_key", "username", "password",
    "uuid", "matching_path", "user_id", "sni_hostname", "data", "url", "s1", "s2", "h1", "h2", "h3", "h4",
    "dest", "short_ids", "short_id", "cert", "key", "certificate_source", "mldsa65_seed",
    "tls_buffer_size", "client_ca_certs", "alpn_protocols",
})
_EDITABLE_LITERALS = frozenset({
    "mtu", "persistent_keepalive", "interval", "timeout", "tolerance", "lazy",
    "udp_enabled", "vision", "max_time_diff", "path",
})
_EDITABLE_MASKED = frozenset({
    "address", "private_key", "public_key", "pre_shared_key", "username", "password",
    "uuid", "user_id", "sni_hostname", "data", "addresses", "allowed_ips",
    "s1", "s2", "h1", "h2", "h3", "h4", "dest", "short_ids", "short_id",
})


class NativeJsonEditError(ValueError):
    """The submitted structure is not an allowed write-only native JSON edit."""


def _sign(config_id: str, revision: int, path: str) -> dict[str, str]:
    raw_key = os.environ.get("WAYLANE_TLS_SECRET_KEY", "")
    try:
        secret = base64.urlsafe_b64decode(raw_key)
    except (ValueError, TypeError):
        raise NativeJsonEditError("Native JSON guard key is unavailable") from None
    if len(secret) != 32:
        raise NativeJsonEditError("Native JSON guard key is unavailable")
    message = f"waylane-native-json-v1:{config_id}:{revision}:{path}".encode()
    return {MARKER: hmac.new(secret, message, hashlib.sha256).hexdigest()[:24]}


def _public_literal_allowed(field: str, path: str) -> bool:
    """Never infer that a future nested field named `name` is public.

    Structural values are only projected at documented native positions; an
    unknown protocol extension can use common field names for private data.
    """
    tokens = path.strip("/").split("/")
    if tokens[0] in {"inbounds", "outbounds", "groups", "certificates"}:
        tokens = tokens[1:]
    else:
        return False
    if len(tokens) == 2:
        return field in {
            "name", "client_group", "pem", "type", "transport", "default",
            "interval", "timeout", "tolerance", "lazy",
        }
    if field == "name":
        return ((len(tokens) == 4 and tokens[1] == "client_chains" and tokens[2].isdecimal())
                or (len(tokens) == 6 and tokens[1] == "client_chains"
                    and tokens[2].isdecimal() and tokens[3] == "chain" and tokens[4].isdecimal()))
    if field == "type":
        return tokens[-2] == "protocol"
    if field == "path":
        return len(tokens) == 3 and tokens[1] == "protocol"
    if field in {"traffic", "udp_enabled", "mtu", "persistent_keepalive"}:
        return tokens[-2] == "protocol"
    if field == "version":
        return tokens[-2] == "amnezia"
    if field in {"vision", "max_time_diff"}:
        return len(tokens) >= 5 and tokens[-2] == "fields" and "reality_targets" in tokens
    return False


def _project(value: Any, *, key: str, path: str, config_id: str, revision: int) -> Any:
    if key in _TARGET_MAPS and isinstance(value, dict):
        # JSON array order is deterministic for this revision. The original
        # map and private DNS keys never reach the browser or the patch body.
        return [
            {"target_index": index, "fields": _project(
                target, key="__target__", path=f"{path}/{index}/fields",
                config_id=config_id, revision=revision,
            )}
            for index, (_, target) in enumerate(sorted(value.items()))
        ]
    if key in _CHILD_OBJECTS and isinstance(value, dict):
        return {
            name: _project(child, key=name, path=f"{path}/{name}", config_id=config_id,
                           revision=revision)
            for name, child in value.items()
            if (name in _VISIBLE and _public_literal_allowed(name, f"{path}/{name}"))
            or name in _CHILD_OBJECTS or name in _CHILD_ARRAYS
            or name in _MASKED_SCALARS or name in _TARGET_MAPS
        }
    if key in _CHILD_ARRAYS and isinstance(value, list):
        return [
            _project(child, key=key, path=f"{path}/{index}", config_id=config_id,
                     revision=revision)
            for index, child in enumerate(value)
        ]
    if key in {"peers", "client_chains", "chain", "__root__", "__target__"} and isinstance(value, dict):
        return {
            name: _project(child, key=name, path=f"{path}/{name}", config_id=config_id,
                           revision=revision)
            for name, child in value.items()
            if (name in _VISIBLE and _public_literal_allowed(name, f"{path}/{name}"))
            or name in _CHILD_OBJECTS or name in _CHILD_ARRAYS
            or name in _MASKED_SCALARS or name in _TARGET_MAPS
        }
    if key in _VISIBLE and _public_literal_allowed(key, path) and type(value) in {str, int, float, bool}:
        return deepcopy(value)
    return _sign(config_id, revision, path)


def protected_json_document(entries: list[dict], config_id: str, revision: int) -> list[dict]:
    """Only an edited structural projection, not the native source or all its keys."""
    return [
        _project(item, key="__root__", path=entry_pointer(item), config_id=config_id, revision=revision)
        for item in entries
    ]


def _protected_scalar(value: Any, *, key: str, path: str, previous: Any) -> Any:
    if key not in _EDITABLE_MASKED:
        raise NativeJsonEditError("This native field cannot be replaced in guarded JSON")
    awg_bounds = {"s1": (0, 1024), "s2": (0, 1024), "h1": (1, 4294967295),
                  "h2": (1, 4294967295), "h3": (1, 4294967295), "h4": (1, 4294967295)}
    if key in awg_bounds:
        if type(value) is not int or not awg_bounds[key][0] <= value <= awg_bounds[key][1]:
            raise NativeJsonEditError("Invalid protected AmneziaWG parameter")
        return value
    if key in {"short_ids", "short_id"}:
        if not isinstance(value, str) or (value and not re.fullmatch(r"(?:[0-9a-f]{2}){1,8}", value)):
            raise NativeJsonEditError("REALITY short ID must be an even-length lowercase hex value")
        return value
    if not isinstance(value, str) or not value:
        raise NativeJsonEditError("Protected JSON field requires a supported replacement string")
    try:
        if key in {"private_key", "public_key", "pre_shared_key"}:
            # The previous ciphertext owns the field's native encoding.
            # WireGuard uses padded base64; REALITY uses URL-safe X25519.
            if key in {"private_key", "public_key"} and isinstance(previous, str) and len(previous) == 43:
                return _private_key(value)
            return _key(value)
        if key in {"uuid", "user_id"}:
            return _client_uuid(value)
        if key == "sni_hostname":
            return _dns(value)
        if key == "dest":
            return _destination(value)
        if key in {"username", "password"}:
            if not 1 <= len(value.encode()) <= 255:
                raise NativeJsonEditError("Native proxy credentials must contain 1–255 bytes")
            return value
        if key == "data":
            if len(value.encode()) > 65536:
                raise NativeJsonEditError("Native PEM content exceeds supported size")
            return value
        if key == "address":
            if "/client_chains/" in path:
                return _endpoint(value)
            # Native listener address validation is enforced by _write_native_document.
            return value
        if key in {"addresses", "allowed_ips"}:
            parsed = (ip_interface(value) if key == "addresses" else ip_network(value, strict=True))
            if str(parsed) != value:
                raise NativeJsonEditError("WireGuard CIDR must be canonical")
            return value
    except (ValueError, TypeError) as exc:
        raise NativeJsonEditError("The replacement native field is invalid") from exc
    raise NativeJsonEditError("Protected native field cannot be edited here")


def _changed_literal(previous: Any, changed: Any, *, key: str) -> Any:
    if key not in _EDITABLE_LITERALS or type(previous) is not type(changed):
        raise NativeJsonEditError("Native structural identity or type cannot be changed here")
    if type(changed) is str and key == "path":
        try:
            return managed_xhttp_fields("127.0.0.1", 1024, changed)[1]
        except (ValueError, TypeError) as exc:
            raise NativeJsonEditError("XHTTP path must be a printable absolute HTTP path") from exc
    if type(changed) is int:
        bounds = {
            "mtu": (576, 9000), "persistent_keepalive": (0, 600),
            "max_time_diff": (0, 86400000),
            "interval": (5, 3600), "timeout": (100, 60000),
            "tolerance": (0, 10000),
        }
        if key not in bounds or not bounds[key][0] <= changed <= bounds[key][1]:
            raise NativeJsonEditError("Numeric native setting is out of supported range")
    elif type(changed) is not bool or key not in {"lazy", "udp_enabled", "vision"}:
        raise NativeJsonEditError("Only bounded numeric or boolean settings are editable")
    return changed


def _merge_projected(original, projected, edited, *, key, path, config_id, revision):
    try:
        return _merge_field(original, projected, edited, key=key, path=path, config_id=config_id, revision=revision)
    except NativeJsonEditError as exc:
        if not hasattr(exc, "pointer"):
            exc.pointer = path
        raise


def _merge_field(original: Any, projected: Any, edited: Any, *, key: str, path: str,
                     config_id: str, revision: int) -> Any:
    if key in _TARGET_MAPS and isinstance(projected, list):
        if not isinstance(original, dict) or not isinstance(edited, list) or len(edited) != len(projected):
            raise NativeJsonEditError("TLS/REALITY target count cannot change in guarded JSON")
        result = deepcopy(original)
        for index, hostname in enumerate(sorted(original)):
            original_view = projected[index]
            new_view = edited[index]
            if (not isinstance(new_view, dict) or set(new_view) != {"target_index", "fields"}
                    or new_view.get("target_index") != index):
                raise NativeJsonEditError("TLS/REALITY targets cannot be reordered or renamed")
            result[hostname] = _merge_projected(
                original[hostname], original_view["fields"], new_view["fields"], key="__target__",
                path=f"{path}/{index}/fields", config_id=config_id, revision=revision,
            )
        return result
    if isinstance(projected, dict) and MARKER in projected:
        if edited == projected:
            return deepcopy(original)
        if isinstance(edited, dict):
            raise NativeJsonEditError("Protected marker cannot be forged, moved or replaced by an object")
        # Only existing scalar fields, not unknown nested maps or dynamic keys.
        return _protected_scalar(edited, key=key, path=path, previous=original)
    if isinstance(projected, dict):
        if not isinstance(edited, dict) or set(edited) != set(projected):
            raise NativeJsonEditError("Protected JSON object structure must remain unchanged")
        result = deepcopy(original)
        for field in projected:
            result[field] = _merge_projected(
                original[field], projected[field], edited[field], key=field,
                path=f"{path}/{field}", config_id=config_id, revision=revision,
            )
        if key == "amnezia" and result != original:
            try:
                return _amnezia(result)
            except (TypeError, ValueError) as exc:
                raise NativeJsonEditError("Invalid AmneziaWG parameters") from exc
        if key == "__target__" and result != original and result.get("vision") is True:
            inner = result.get("protocol")
            if not isinstance(inner, dict) or inner.get("type") != "vless":
                raise NativeJsonEditError("REALITY Vision requires VLESS as the inner protocol")
        return result
    if isinstance(projected, list):
        if not isinstance(edited, list) or len(edited) != len(projected):
            raise NativeJsonEditError("Protected native arrays cannot be resized in JSON mode")
        return [
            _merge_projected(original[index], view, edited[index], key=key,
                             path=f"{path}/{index}", config_id=config_id, revision=revision)
            for index, view in enumerate(projected)
        ]
    if type(projected) is not type(edited):
        raise NativeJsonEditError("Native JSON field type cannot be changed")
    if edited == projected:
        return deepcopy(original)
    return _changed_literal(original, edited, key=key)


def apply_protected_json_document(entries: list[dict], edited: list[dict],
                                  config_id: str, revision: int) -> list[dict]:
    """Merge only explicitly edited allowlisted fields; preserve everything else.

    Original identity, topology, unknown fields, and protected values remain
    behind the Backend. The native editor and bound preset CAS apply afterward.
    """
    if not isinstance(edited, list) or len(edited) != len(entries):
        raise NativeJsonEditError("Native JSON entry count and ordering are fixed in this view")
    if len(json.dumps(edited, ensure_ascii=False, allow_nan=False).encode()) > MAX_NATIVE_BYTES * 3:
        raise NativeJsonEditError("Native JSON edit is too large")
    projected = protected_json_document(entries, config_id, revision)
    return [
        _merge_projected(entry, projected[index], edited[index], key="__root__",
                         path=entry_pointer(entry), config_id=config_id, revision=revision)
        for index, entry in enumerate(entries)
    ]

def protected_document_v1(entries: list[dict], config_id: str, revision: int) -> dict:
    """Expose native section names and only approved fields in each object."""
    from app.core_configs_catalog.document import source_record

    record = source_record(entries)
    native = record["document"]
    safe = {"version": 1, "inbounds": {}}
    projected = protected_json_document(entries, config_id, revision)
    for hint, view in zip(record["order"], projected, strict=True):
        section = hint["section"]
        name = hint.get("name")
        item = dict(view)
        if section in {"settings", "document_sections"}:
            continue
        if section == "inbounds":
            item.pop("name", None)
            if "address" in item:
                item["listen"] = item.pop("address")
            item["routing"] = native[section][name]["routing"]
        elif section == "groups":
            item.pop("client_group", None)
        elif section == "certificates":
            item.pop("pem", None)
            item["type"] = "pem"
        elif section == "outbounds":
            leaf = native[section][name]
            item = _project(leaf, key="__root__", path="/outbounds/" + _escape(name), config_id=config_id, revision=revision)
            if "server" in leaf:
                item["server"] = _sign(config_id, revision, "/outbounds/" + _escape(name) + "/server")
            if "anti_dpi" in leaf:
                item["anti_dpi"] = _sign(config_id, revision, "/outbounds/" + _escape(name) + "/anti_dpi")
        safe.setdefault(section, {})[name] = item
    for name, policy in native.get("routing", {}).items():
        rules = []
        for index, rule in enumerate(policy.get("rules", [])):
            if isinstance(rule, str):
                rules.append(rule)
                continue
            root = f"/routing/{_escape(name)}/rules/{index}"
            masked = {key: _sign(config_id, revision, root + "/" + key) for key in rule}
            masked["action"] = rule["action"]
            if "no_resolve" in rule:
                masked["no_resolve"] = rule["no_resolve"]
            rules.append(masked)
        safe.setdefault("routing", {})[name] = {"rules": rules, "default": policy["default"]}
    for section in ("dns", "settings", "chains", "rule_sets", "probes"):
        if section not in native:
            continue
        keys = native[section]
        if section == "settings":
            keys = keys.keys() & {"anti_dpi_profiles", "reload_grace_secs"}
        safe[section] = {key: _sign(config_id, revision, f"/{section}/{_escape(key)}") for key in keys}
    return safe


def _escape(name: str) -> str:
    return name.replace("~", "~0").replace("/", "~1")


def apply_document_v1(entries: list[dict], edited: dict, config_id: str, revision: int) -> list[dict]:
    from app.core_configs_catalog.document import project_record, source_record

    projected = protected_document_v1(entries, config_id, revision)
    if type(edited.get("version")) is not int or set(edited) != set(projected) or edited["version"] != 1:
        raise NativeJsonEditError("Expected protected JSON v1")
    record = source_record(entries)
    doc = record["document"]
    for section, objects in projected.items():
        if section == "version":
            continue
        changes = edited[section]
        if not isinstance(changes, dict) or set(changes) != set(objects):
            raise NativeJsonEditError(f"Unexpected structure at /{section}")
        for name, view in objects.items():
            value = changes[name]
            path = f"/{section}/{_escape(name)}"
            if value == view:
                continue
            if section not in {"inbounds", "outbounds", "groups", "certificates"}:
                raise NativeJsonEditError(f"Use the dedicated form at {path}")
            if not isinstance(value, dict) or set(view) != set(value):
                raise NativeJsonEditError(f"Invalid fields at {path}")
            for key in ("listen", "server"):
                if key in view and value[key] != view[key]:
                    if not isinstance(value[key], str) or not value[key]:
                        raise NativeJsonEditError(f"Expected an address at {path}/{key}")
                    doc[section][name][key] = _endpoint(value[key]) if key == "server" else value[key]
                    value = {**value, key: view[key]}
            try:
                doc[section][name] = _merge_projected(doc[section][name], view, value, key="__root__",
                                                       path=path, config_id=config_id, revision=revision)
            except NativeJsonEditError as exc:
                if not hasattr(exc, "pointer"):
                    exc.pointer = path
                raise
    return project_record(record)
