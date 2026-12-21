"""Change an inbound's transport in place while preserving listener-level routing and DNS."""

from collections.abc import Callable
from copy import deepcopy

from . import editable_managed_xhttp, managed_xhttp_entry
from .endpoints import edit_endpoint, endpoint_kind, rewrap_tcp_endpoint
from .reality import editable_reality_listener, native_reality_entry

type CertificateValidation = Callable[[str, str], object]

_PROTOCOLS = {
    "reality": "vless", "xhttp": "vless", "vless": "vless", "tls-vless": "vless",
    "vmess": "vmess", "tls-vmess": "vmess", "trojan": "trojan", "tls-trojan": "trojan",
}


def _variant(entry: dict) -> str | None:
    if editable_reality_listener(entry):
        return "reality"
    if editable_managed_xhttp(entry):
        return "xhttp"
    return endpoint_kind(entry, False)


def _target_variant(target: dict) -> str:
    if target["operation"] == "reality_create":
        return "reality"
    if target["operation"] == "xhttp_create":
        return "xhttp"
    if target["operation"] != "endpoint_edit" or target["direction"] != "inbound" or not target["create"]:
        raise ValueError("A transport switch requires a new inbound definition")
    if target["protocol"] in {"reality", "xhttp"}:
        raise ValueError("Use the designated transport constructor")
    return target["protocol"]


def _validate_switch(current: dict, change: dict) -> None:
    previous = change["previous"]
    target = change["target"]
    variant = _target_variant(target)
    if current["name"] != target["name"] or previous != _variant(current):
        raise ValueError("Inbound changed since the editor was opened")
    if previous == variant or variant not in _PROTOCOLS or _PROTOCOLS.get(previous) != _PROTOCOLS[variant]:
        raise ValueError("Transport must belong to the same inbound protocol")
    replaces_access = previous in {"xhttp", "reality"} or variant in {"xhttp", "reality"}
    if replaces_access and change.get("confirm_access_replacement") is not True:
        raise ValueError("Confirm replacement of VLESS credentials and access settings")


def _new_transport(original: dict, target: dict, validate_certificate: CertificateValidation) -> list[dict]:
    fields = dict(target)
    operation = fields.pop("operation")
    if operation == "xhttp_create":
        return [managed_xhttp_entry(**fields)]
    if operation == "reality_create":
        if fields.get("vless_user_id") is not None:
            fields["vless_user_id"] = str(fields["vless_user_id"])
        return [native_reality_entry(**fields)]
    if endpoint_kind(original, False):
        return rewrap_tcp_endpoint(original, target, validate_certificate)
    return edit_endpoint([], target, validate_certificate=validate_certificate)


def _references(value: object, key: str) -> bool:
    if isinstance(value, dict):
        return any(_references(child, key) for child in value.values())
    if isinstance(value, list):
        return any(_references(child, key) for child in value)
    return value == key


def _without_unused_pair(entries: list[dict], original: dict) -> list[dict]:
    target = original["protocol"].get("default_target", {})
    name = original["name"]
    owned = {f"{name}-{key}" for key in ("cert", "key") if target.get(key) == f"{name}-{key}"}
    if not owned:
        return entries
    others = [entry for entry in entries if entry.get("pem") not in owned]
    unused = {key for key in owned if not _references(others, key)}
    return [entry for entry in entries if entry.get("pem") not in unused]


def switch_inbound(entries: list[dict], change: dict, validate_certificate: CertificateValidation) -> list[dict]:
    matches = [index for index, entry in enumerate(entries) if entry.get("name") == change["name"]]
    if len(matches) != 1:
        raise ValueError("Missing or ambiguous inbound")
    index = matches[0]
    original = entries[index]
    _validate_switch(original, change)
    replacement, *resources = _new_transport(original, change["target"], validate_certificate)
    result = deepcopy(entries)
    result[index].update(address=replacement["address"], protocol=replacement["protocol"])
    result = _without_unused_pair(result, original)
    if any(entry.get("pem") == resource["pem"] for entry in result for resource in resources):
        raise ValueError("Certificate name already used")
    return [*result, *resources]
