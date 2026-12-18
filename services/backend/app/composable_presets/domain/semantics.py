"""Portable protocol material, never arbitrary engine configuration fragments."""

import base64
import re
from dataclasses import dataclass, field

PORTABLE_REALITY = "shared.reality"
PORTABLE_VLESS = "shared.vless"
PORTABLE_ROUTING = "shared.routing"

PORTABLE_SLOTS = {
    PORTABLE_REALITY: ("reality.material", "object", "merge"),
    PORTABLE_VLESS: ("vless.decryption", "string", "replace"),
    PORTABLE_ROUTING: ("routing.rules", "array", "replace"),
}
_DNS_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\Z", re.ASCII)
_SHORT_ID = re.compile(r"(?:[0-9a-f]{2}){1,8}\Z", re.ASCII)
_KEY = re.compile(r"[a-zA-Z0-9_-]{43}\Z", re.ASCII)
_VLESS_MODE = re.compile(r"mlkem768x25519plus\.(native|xorpub|random)\.[A-Za-z0-9._-]+\Z", re.ASCII)


class PortablePresetError(ValueError):
    """Schema permits only values with an explicit supported engine translation."""


@dataclass(frozen=True)
class RealityPreset:
    private_key: str = field(repr=False)
    short_ids: tuple[str, ...]


@dataclass(frozen=True)
class VlessPreset:
    decryption: str = field(repr=False)
    encryption: str = field(repr=False)


@dataclass(frozen=True)
class RoutingRule:
    domains: tuple[str, ...]
    action: str


@dataclass(frozen=True)
class RoutingPreset:
    rules: tuple[RoutingRule, ...]


type PortablePreset = RealityPreset | VlessPreset | RoutingPreset


def is_portable_kind(kind: str) -> bool:
    return kind in PORTABLE_SLOTS


def _fields(value: object, *keys: str) -> dict:
    if not isinstance(value, dict) or value.keys() != set(keys):
        raise PortablePresetError("Reusable block contains unknown or missing semantic fields")
    return value


def _reality(value: object) -> RealityPreset:
    fields = _fields(value, "private_key", "short_ids")
    key, ids = fields["private_key"], fields["short_ids"]
    if not isinstance(key, str) or not _KEY.fullmatch(key):
        raise PortablePresetError("REALITY key must be canonical base64url X25519 material")
    decoded = base64.urlsafe_b64decode(key + "=")
    if base64.urlsafe_b64encode(decoded).decode().rstrip("=") != key or not any(decoded):
        raise PortablePresetError("Invalid REALITY key encoding")
    if not isinstance(ids, list) or not 1 <= len(ids) <= 16:
        raise PortablePresetError("REALITY requires 1–16 explicit short IDs")
    if any(not isinstance(item, str) or not _SHORT_ID.fullmatch(item) for item in ids) or len(set(ids)) != len(ids):
        raise PortablePresetError("REALITY short IDs must be distinct lowercase hexadecimal values")
    return RealityPreset(key, tuple(ids))


def _vless_mode(value: object) -> str:
    match = _VLESS_MODE.fullmatch(value) if isinstance(value, str) and len(value) <= 8192 else None
    if match is None:
        raise PortablePresetError("Unsupported VLESS encryption representation")
    return match.group(1)


def _vless(value: object) -> VlessPreset:
    fields = _fields(value, "decryption", "encryption")
    decrypt, encrypt = fields["decryption"], fields["encryption"]
    if _vless_mode(decrypt) != _vless_mode(encrypt):
        raise PortablePresetError("VLESS server and client traffic modes must match")
    return VlessPreset(decrypt, encrypt)


def _exact_domain(value: object) -> bool:
    return (isinstance(value, str) and len(value) <= 253 and "." in value
            and any(not char.isdigit() for char in value.split(".")[-1])
            and all(_DNS_LABEL.fullmatch(part) for part in value.split(".")))


def _routing_rule(value: object) -> RoutingRule:
    fields = _fields(value, "domains", "action")
    names, action = fields["domains"], fields["action"]
    if not isinstance(names, list) or not 1 <= len(names) <= 16 or not all(map(_exact_domain, names)):
        raise PortablePresetError("Routing requires explicit exact DNS domain names")
    if len(set(names)) != len(names) or action not in ("direct", "reject"):
        raise PortablePresetError("Routing requires distinct domains and direct/reject actions")
    return RoutingRule(tuple(names), action)


def _routing(value: object) -> RoutingPreset:
    rows = _fields(value, "rules")["rules"]
    if not isinstance(rows, list) or not 1 <= len(rows) <= 16:
        raise PortablePresetError("Routing requires 1–16 ordered rules")
    rules = tuple(map(_routing_rule, rows))
    all_names = [name for rule in rules for name in rule.domains]
    if len(set(all_names)) != len(all_names):
        raise PortablePresetError("Routing rules must not assign one domain twice")
    return RoutingPreset(rules)


def parse_portable(kind: str, source: object) -> PortablePreset:
    if kind == PORTABLE_REALITY:
        return _reality(source)
    if kind == PORTABLE_VLESS:
        return _vless(source)
    if kind == PORTABLE_ROUTING:
        return _routing(source)
    raise PortablePresetError("Unsupported reusable semantic kind")
