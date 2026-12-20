"""Guarded JSON editing for encrypted native BlazeCore documents.

The browser receives only an allowlisted structural projection, with opaque
path/revision-bound markers for existing protected fields. Unknown native
fields are not serialized into the public projection and always survive writes.
No free-form input is interpreted as an expansion of a secret placeholder.
"""

import json
import re
from collections.abc import Callable
from copy import deepcopy
from ipaddress import ip_interface, ip_network
from typing import Any

from app.core_configs_catalog.domain import managed_xhttp_fields
from app.core_configs_catalog.domain.egress import _endpoint
from app.core_configs_catalog.domain.owner_pointer import entry_pointer
from app.core_configs_catalog.domain.reality import _client_uuid, _destination, _dns, _private_key
from app.core_configs_catalog.domain.wireguard import _amnezia, _key

MARKER = "$waylane_protected"
MarkerSigner = Callable[[str], dict[str, str]]
SourceRecord = Callable[[list[dict]], dict]
ProjectRecord = Callable[[dict], list[dict]]
# These keys are data-schema names, never names inferred from stored secrets.
_VISIBLE = frozenset({
    "name", "client_group", "pem", "type", "transport", "traffic", "default", "version", "managed_users",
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


def _visible_nested_literal(field: str, tokens: list[str]) -> bool:
    if field == "name":
        return ((len(tokens) == 4 and tokens[1] == "client_chains" and tokens[2].isdecimal())
                or (len(tokens) == 6 and tokens[1] == "client_chains"
                    and tokens[2].isdecimal() and tokens[3] == "chain" and tokens[4].isdecimal()))
    if field == "path":
        return len(tokens) == 3 and tokens[1] == "protocol"
    if field in {"type", "traffic", "udp_enabled", "mtu", "persistent_keepalive"}:
        return tokens[-2] == "protocol"
    if field == "managed_users":
        return tokens[-2] == "protocol" and "reality_targets" in tokens
    if field == "version":
        return tokens[-2] == "amnezia"
    if field in {"vision", "max_time_diff"}:
        return len(tokens) >= 5 and tokens[-2] == "fields" and "reality_targets" in tokens
    return False


def _public_literal_allowed(field: str, path: str) -> bool:
    """Expose structural values only in documented native positions."""
    tokens = path.strip("/").split("/")
    if tokens[0] not in {"inbounds", "outbounds", "groups", "certificates"}:
        return False
    tokens = tokens[1:]
    if len(tokens) == 2:
        return field in {"name", "client_group", "pem", "type", "transport", "default",
                         "interval", "timeout", "tolerance", "lazy"}
    return _visible_nested_literal(field, tokens)


def _project_object(value: dict, path: str, sign: MarkerSigner) -> dict:
    return {
        name: _project(child, key=name, path=f"{path}/{name}", sign=sign)
        for name, child in value.items()
        if (name in _VISIBLE and _public_literal_allowed(name, f"{path}/{name}"))
        or name in _CHILD_OBJECTS or name in _CHILD_ARRAYS
        or name in _MASKED_SCALARS or name in _TARGET_MAPS
    }


def _project_targets(value: dict, path: str, sign: MarkerSigner) -> list:
    # Private native map keys are never sent as JSON property names.
    return [
        {"target_index": index, "fields": _project(
            target, key="__target__", path=f"{path}/{index}/fields", sign=sign,
        )}
        for index, (_, target) in enumerate(sorted(value.items()))
    ]


def _project(value: Any, *, key: str, path: str, sign: MarkerSigner) -> Any:
    if key in _TARGET_MAPS and isinstance(value, dict):
        return _project_targets(value, path, sign)
    if key in _CHILD_ARRAYS and isinstance(value, list):
        return [_project(child, key=key, path=f"{path}/{i}", sign=sign)
                for i, child in enumerate(value)]
    if isinstance(value, dict) and key in _CHILD_OBJECTS | {"peers", "client_chains", "chain", "__root__", "__target__"}:
        return _project_object(value, path, sign)
    if key in _VISIBLE and _public_literal_allowed(key, path) and type(value) in {str, int, float, bool}:
        return deepcopy(value)
    return sign(path)


def protected_json_document(entries: list[dict], sign: MarkerSigner) -> list[dict]:
    """Only an edited structural projection, not the native source or all its keys."""
    return [
        _project(item, key="__root__", path=entry_pointer(item), sign=sign)
        for item in entries
    ]


_GUARDED_AWG_BOUNDS = {"s1": (0, 1024), "s2": (0, 1024), "h1": (1, 4294967295),
                       "h2": (1, 4294967295), "h3": (1, 4294967295), "h4": (1, 4294967295)}
_GUARDED_TEXT_CONVERTERS = {"uuid": _client_uuid, "user_id": _client_uuid, "sni_hostname": _dns, "dest": _destination}


def _guarded_key(value: str, key: str, previous: Any) -> str:
    # The existing native field determines its encoding.
    if key in {"private_key", "public_key"} and isinstance(previous, str) and len(previous) == 43:
        return _private_key(value)
    return _key(value)


def _guarded_cidr(value: str, key: str) -> str:
    parsed = ip_interface(value) if key == "addresses" else ip_network(value, strict=True)
    if str(parsed) != value:
        raise NativeJsonEditError("WireGuard CIDR must be canonical")
    return value


def _guarded_text(value: str, key: str, path: str, previous: Any) -> str | None:
    if key in {"private_key", "public_key", "pre_shared_key"}:
        return _guarded_key(value, key, previous)
    if key in _GUARDED_TEXT_CONVERTERS:
        return _GUARDED_TEXT_CONVERTERS[key](value)
    if key in {"username", "password"}:
        if not 1 <= len(value.encode()) <= 255:
            raise NativeJsonEditError("Native proxy credentials must contain 1-255 bytes")
    elif key == "data":
        if len(value.encode()) > 65536:
            raise NativeJsonEditError("Native PEM content exceeds supported size")
    elif key == "address":
        return _endpoint(value) if "/client_chains/" in path else value
    elif key in {"addresses", "allowed_ips"}:
        return _guarded_cidr(value, key)
    else:
        return None
    return value


def _protected_scalar(value: Any, *, key: str, path: str, previous: Any) -> Any:
    if key not in _EDITABLE_MASKED:
        raise NativeJsonEditError("This native field cannot be replaced in guarded JSON")
    if key in _GUARDED_AWG_BOUNDS:
        minimum, maximum = _GUARDED_AWG_BOUNDS[key]
        if type(value) is not int or not minimum <= value <= maximum:
            raise NativeJsonEditError("Invalid protected AmneziaWG parameter")
        return value
    if key in {"short_ids", "short_id"}:
        if not isinstance(value, str) or (value and not re.fullmatch(r"(?:[0-9a-f]{2}){1,8}", value)):
            raise NativeJsonEditError("REALITY short ID must be an even-length lowercase hex value")
        return value
    if not isinstance(value, str) or not value:
        raise NativeJsonEditError("Protected JSON field requires a supported replacement string")
    try:
        converted = _guarded_text(value, key, path, previous)
    except (ValueError, TypeError) as exc:
        raise NativeJsonEditError("The replacement native field is invalid") from exc
    if converted is None:
        raise NativeJsonEditError("Protected native field cannot be edited here")
    return converted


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


def _merge_projected(original, projected, edited, *, key, path):
    try:
        return _merge_field(original, projected, edited, key=key, path=path)
    except NativeJsonEditError as exc:
        if not hasattr(exc, "pointer"):
            exc.pointer = path
        raise


def _merge_targets(original: Any, projected: list, edited: Any, path: str) -> dict:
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
            path=f"{path}/{index}/fields",
        )
    return result


def _merge_marker(original: Any, projected: dict, edited: Any, key: str, path: str) -> Any:
    if edited == projected:
        return deepcopy(original)
    if isinstance(edited, dict):
        raise NativeJsonEditError("Protected marker cannot be forged, moved or replaced by an object")
    return _protected_scalar(edited, key=key, path=path, previous=original)


def _validate_changed_object(result: dict, original: dict, key: str) -> dict:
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


def _merge_object(original, projected, edited, *, key, path):
    if not isinstance(edited, dict) or set(edited) != set(projected):
        raise NativeJsonEditError("Protected JSON object structure must remain unchanged")
    result = deepcopy(original)
    for field in projected:
        result[field] = _merge_projected(
            original[field], projected[field], edited[field], key=field,
            path=f"{path}/{field}",
        )
    return _validate_changed_object(result, original, key)


def _merge_array(original, projected, edited, *, key, path):
    if not isinstance(edited, list) or len(edited) != len(projected):
        raise NativeJsonEditError("Protected native arrays cannot be resized in JSON mode")
    return [
        _merge_projected(original[index], view, edited[index], key=key,
                         path=f"{path}/{index}")
        for index, view in enumerate(projected)
    ]


def _merge_field(original: Any, projected: Any, edited: Any, *, key: str, path: str) -> Any:
    if key in _TARGET_MAPS and isinstance(projected, list):
        return _merge_targets(original, projected, edited, path)
    if isinstance(projected, dict) and MARKER in projected:
        return _merge_marker(original, projected, edited, key, path)
    if isinstance(projected, dict):
        return _merge_object(original, projected, edited, key=key, path=path)
    if isinstance(projected, list):
        return _merge_array(original, projected, edited, key=key, path=path)
    if type(projected) is not type(edited):
        raise NativeJsonEditError("Native JSON field type cannot be changed")
    if edited == projected:
        return deepcopy(original)
    return _changed_literal(original, edited, key=key)


def apply_protected_json_document(entries: list[dict], edited: list[dict],
                                  sign: MarkerSigner, *, max_patch_bytes: int) -> list[dict]:
    """Merge only explicitly edited allowlisted fields; preserve everything else.

    Original identity, topology, unknown fields, and protected values remain
    behind the Backend. The native editor and bound preset CAS apply afterward.
    """
    if not isinstance(edited, list) or len(edited) != len(entries):
        raise NativeJsonEditError("Native JSON entry count and ordering are fixed in this view")
    if len(json.dumps(edited, ensure_ascii=False, allow_nan=False).encode()) > max_patch_bytes:
        raise NativeJsonEditError("Native JSON edit is too large")
    projected = protected_json_document(entries, sign)
    return [
        _merge_projected(entry, projected[index], edited[index], key="__root__",
                         path=entry_pointer(entry))
        for index, entry in enumerate(entries)
    ]

def _public_leaf(leaf: dict, path: str, sign: MarkerSigner) -> dict:
    item = _project(leaf, key="__root__", path=path, sign=sign)
    for field in ("server", "anti_dpi"):
        if field in leaf:
            item[field] = sign(path + "/" + field)
    return item


def _public_document_item(section: str, name: str, view: dict, native: dict, sign: MarkerSigner) -> dict:
    item = dict(view)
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
        item = _public_leaf(native[section][name], "/outbounds/" + _escape(name), sign)
    return item


def _public_rule(rule: Any, root: str, sign: MarkerSigner) -> Any:
    if isinstance(rule, str):
        return rule
    masked = {key: sign(root + "/" + key) for key in rule}
    masked["action"] = rule["action"]
    if "no_resolve" in rule:
        masked["no_resolve"] = rule["no_resolve"]
    return masked


def _public_policies(native: dict, safe: dict, sign: MarkerSigner) -> None:
    for name, policy in native.get("routing", {}).items():
        root = f"/routing/{_escape(name)}/rules"
        rules = [_public_rule(rule, f"{root}/{index}", sign)
                 for index, rule in enumerate(policy.get("rules", []))]
        safe.setdefault("routing", {})[name] = {"rules": rules, "default": policy["default"]}


def _mask_document_sections(native: dict, safe: dict, sign: MarkerSigner) -> None:
    for section in ("dns", "settings", "chains", "rule_sets", "probes"):
        if section not in native:
            continue
        keys = native[section]
        if section == "settings":
            keys = keys.keys() & {"anti_dpi_profiles", "reload_grace_secs"}
        safe[section] = {key: sign(f"/{section}/{_escape(key)}") for key in keys}


def protected_document_v1(entries: list[dict], sign: MarkerSigner, *, source_record: SourceRecord) -> dict:
    """Expose native section names and only approved fields in each object."""
    record = source_record(entries)
    native = record["document"]
    safe = {"version": 1, "inbounds": {}}
    projected = protected_json_document(entries, sign)
    for hint, view in zip(record["order"], projected, strict=True):
        section = hint["section"]
        name = hint.get("name")
        if section in {"settings", "document_sections"}:
            continue
        item = _public_document_item(section, name, view, native, sign)
        safe.setdefault(section, {})[name] = item
    _public_policies(native, safe, sign)
    _mask_document_sections(native, safe, sign)
    return safe


def _escape(name: str) -> str:
    return name.replace("~", "~0").replace("/", "~1")


def _merge_addresses(original: dict, view: dict, value: dict, path: str) -> dict:
    for key in ("listen", "server"):
        if key in view and value[key] != view[key]:
            if not isinstance(value[key], str) or not value[key]:
                raise NativeJsonEditError(f"Expected an address at {path}/{key}")
            original[key] = _endpoint(value[key]) if key == "server" else value[key]
            value = {**value, key: view[key]}
    return value


def _apply_public_item(doc: dict, section: str, name: str, view: dict,
                       value: Any) -> None:
    path = f"/{section}/{_escape(name)}"
    if value == view:
        return
    if section not in {"inbounds", "outbounds", "groups", "certificates"}:
        raise NativeJsonEditError(f"Use the dedicated form at {path}")
    if not isinstance(value, dict) or set(view) != set(value):
        raise NativeJsonEditError(f"Invalid fields at {path}")
    original = doc[section][name]
    value = _merge_addresses(original, view, value, path)
    doc[section][name] = _merge_projected(original, view, value, key="__root__",
                                           path=path)


def apply_document_v1(entries: list[dict], edited: dict, sign: MarkerSigner, *,
                      source_record: SourceRecord, project_record: ProjectRecord) -> list[dict]:

    projected = protected_document_v1(entries, sign, source_record=source_record)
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
            _apply_public_item(doc, section, name, view, changes[name])
    return project_record(record)
