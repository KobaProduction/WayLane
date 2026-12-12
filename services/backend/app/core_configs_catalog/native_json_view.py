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
from copy import deepcopy
from ipaddress import ip_interface, ip_network
from typing import Any

from app.core_configs_catalog.egress import _endpoint
from app.core_configs_catalog.reality import _client_uuid, _dns, _private_key
from app.core_configs_catalog.wireguard import _amnezia, _key
from app.node_blazecore_native import MAX_NATIVE_BYTES

MARKER = "$waylane_protected"
# These keys are data-schema names, never names inferred from stored secrets.
_VISIBLE = frozenset({
    "name", "client_group", "pem", "type", "transport", "traffic", "default", "version",
    "udp_enabled", "mtu", "persistent_keepalive", "interval", "timeout", "tolerance",
    "lazy",
})
_CHILD_OBJECTS = frozenset({"protocol", "amnezia"})
_CHILD_ARRAYS = frozenset({"peers", "client_chains", "chain", "addresses", "allowed_ips"})
_MASKED_SCALARS = frozenset({
    "address", "private_key", "public_key", "pre_shared_key", "username", "password",
    "user_id", "sni_hostname", "data", "url", "s1", "s2", "h1", "h2", "h3", "h4",
})
_EDITABLE_LITERALS = frozenset({
    "mtu", "persistent_keepalive", "interval", "timeout", "tolerance", "lazy",
    "udp_enabled",
})
_EDITABLE_MASKED = frozenset({
    "address", "private_key", "public_key", "pre_shared_key", "username", "password",
    "user_id", "sni_hostname", "data", "addresses", "allowed_ips",
    "s1", "s2", "h1", "h2", "h3", "h4",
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


def _project(value: Any, *, key: str, path: str, config_id: str, revision: int) -> Any:
    if key in _CHILD_OBJECTS and isinstance(value, dict):
        return {
            name: _project(child, key=name, path=f"{path}/{name}", config_id=config_id,
                           revision=revision)
            for name, child in value.items()
            if name in _VISIBLE or name in _CHILD_OBJECTS or name in _CHILD_ARRAYS
            or name in _MASKED_SCALARS
        }
    if key in _CHILD_ARRAYS and isinstance(value, list):
        return [
            _project(child, key=key, path=f"{path}/{index}", config_id=config_id,
                     revision=revision)
            for index, child in enumerate(value)
        ]
    if key in {"peers", "client_chains", "chain", "__root__"} and isinstance(value, dict):
        return {
            name: _project(child, key=name, path=f"{path}/{name}", config_id=config_id,
                           revision=revision)
            for name, child in value.items()
            if name in _VISIBLE or name in _CHILD_OBJECTS or name in _CHILD_ARRAYS
            or name in _MASKED_SCALARS
        }
    if key in _VISIBLE and type(value) in {str, int, float, bool}:
        return deepcopy(value)
    return _sign(config_id, revision, path)


def protected_json_document(entries: list[dict], config_id: str, revision: int) -> list[dict]:
    """Only an edited structural projection, not the native source or all its keys."""
    return [
        _project(item, key="__root__", path=f"/{index}", config_id=config_id, revision=revision)
        for index, item in enumerate(entries)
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
    if not isinstance(value, str) or not value:
        raise NativeJsonEditError("Protected JSON field requires a supported replacement string")
    try:
        if key in {"private_key", "public_key", "pre_shared_key"}:
            # The previous ciphertext owns the field's native encoding.
            # WireGuard uses padded base64; REALITY uses URL-safe X25519.
            if key == "public_key" and isinstance(previous, str) and len(previous) == 43:
                return _private_key(value)
            return _key(value)
        if key == "user_id":
            return _client_uuid(value)
        if key == "sni_hostname":
            return _dns(value)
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
    if type(changed) is int:
        bounds = {
            "mtu": (576, 9000), "persistent_keepalive": (0, 600),
        }
        if key not in bounds or not bounds[key][0] <= changed <= bounds[key][1]:
            raise NativeJsonEditError("Numeric native setting is out of supported range")
    elif type(changed) is not bool or key not in {"lazy", "udp_enabled"}:
        raise NativeJsonEditError("Only bounded numeric or boolean settings are editable")
    return changed


def _merge_projected(original: Any, projected: Any, edited: Any, *, key: str, path: str,
                     config_id: str, revision: int) -> Any:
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
                         path=f"/{index}", config_id=config_id, revision=revision)
        for index, entry in enumerate(entries)
    ]
