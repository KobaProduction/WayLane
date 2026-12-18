import json
from copy import deepcopy
from dataclasses import dataclass

ROUTING_TAG = "__routing__"
SHARED_SOURCE_KEY = "reusable_source"


class CorePresetError(ValueError):
    """A managed Core preset, binding or materialization is invalid."""


class CorePresetManagementError(Exception):
    """The managed Core preset operation cannot be completed."""


class PresetNotFound(CorePresetManagementError):
    """The requested preset does not exist."""


class PresetCoreNotFound(CorePresetManagementError):
    """The requested Core does not exist."""


class PresetBindingNotFound(CorePresetManagementError):
    """The requested managed binding does not exist."""


class PresetTargetInvalid(CorePresetManagementError):
    """The preset cannot be projected onto this target."""


class PresetInUseByNode(CorePresetManagementError):
    """An autonomous Node still uses this managed Core profile."""


class PresetNameConflict(CorePresetManagementError):
    """The preset name is already in use for this kind."""


class PresetRevisionConflict(CorePresetManagementError):
    """The preset changed since the caller loaded it."""


class PresetHasReferences(CorePresetManagementError):
    """A managed Core reference still points to this preset."""


class PresetBindingConflict(CorePresetManagementError):
    """Saving the managed binding conflicted with another write."""


@dataclass(frozen=True, slots=True)
class PresetCore:
    id: int
    engine: str | None


@dataclass(frozen=True, slots=True)
class PresetBinding:
    id: str
    preset_id: str


@dataclass(frozen=True, slots=True)
class BindingRequest:
    core_id: int
    preset_id: str
    inbound_tag: str
    expected_core_revision: int | None = None


@dataclass(frozen=True, slots=True)
class PublicBinding:
    id: str
    core_id: int
    preset_id: str
    inbound_tag: str
    kind: str


@dataclass(frozen=True, slots=True)
class ManualBinding:
    core_id: int
    inbound_tag: str


@dataclass(frozen=True, slots=True)
class PresetRevision:
    kind: str
    revision: int


@dataclass(frozen=True, slots=True)
class PresetReference:
    core_id: int
    inbound_tag: str


@dataclass(frozen=True, slots=True)
class CreatedPreset:
    id: str
    name: str
    kind: str
    data: dict
    revision: int = 1


@dataclass(frozen=True, slots=True)
class RenamedPreset:
    id: str
    name: str
    revision: int
    requires_node_apply: bool = False


@dataclass(frozen=True, slots=True)
class ReplacedPreset:
    id: str
    name: str
    kind: str
    data: dict
    affected_core_ids: list[int]
    requires_node_apply: bool


@dataclass(frozen=True, slots=True)
class VlessMaterialShape:
    configured: bool
    supported_handshake: bool
    traffic_mode: str
    length: int


def validate_vless_pair(decrypt: VlessMaterialShape, encrypt: VlessMaterialShape) -> None:
    if not decrypt.configured or not encrypt.configured:
        raise CorePresetError("VLESS preset requires matching server decryption and client encryption")
    if not (decrypt.supported_handshake and encrypt.supported_handshake):
        raise CorePresetError("Unsupported VLESS Encryption handshake")
    if decrypt.traffic_mode != encrypt.traffic_mode:
        raise CorePresetError("VLESS encryption and decryption traffic modes must match")
    if decrypt.length > 8192 or encrypt.length > 8192:
        raise CorePresetError("VLESS encryption values exceed the limit")


def validate_reality_material(
    public_key: str | None, provided: object, short_ids: object, *, has_seed: bool, has_verify: bool
) -> None:
    if not public_key:
        raise CorePresetError("Cannot derive REALITY public key")
    if provided and provided != public_key:
        raise CorePresetError("REALITY public key does not match private key")
    if not isinstance(short_ids, list) or not short_ids or not all(
        isinstance(sid, str) and len(sid) <= 16 and len(sid) % 2 == 0
        and all(c in "0123456789abcdefABCDEF" for c in sid)
        for sid in short_ids
    ):
        raise CorePresetError("REALITY requires valid hexadecimal short IDs")
    if has_verify and not has_seed:
        raise CorePresetError("ML-DSA65 verify requires matching seed")


def validate_preset_routing(routing: object) -> dict:
    if not isinstance(routing, dict) or not isinstance(routing.get("rules"), list):
        raise CorePresetError("Routing preset requires a JSON object with routing.rules array")
    if len(json.dumps(routing).encode()) > 100000:
        raise CorePresetError("Routing preset exceeds the size limit")
    if "waylanePresetId" in routing:
        raise CorePresetError("Routing preset cannot contain another preset reference")
    return routing


def normalize_preset_name(name: str) -> str:
    name = name.strip()
    if not name:
        raise PresetTargetInvalid("Preset name cannot be blank")
    return name


def supports_managed_presets(core: PresetCore) -> bool:
    return core.engine in (None, "xray")


def validate_binding_tag(kind: str, inbound_tag: str) -> None:
    if kind == "routing" and inbound_tag != ROUTING_TAG:
        raise PresetTargetInvalid("Routing binding must use __routing__ as the tag")
    if kind != "routing" and inbound_tag == ROUTING_TAG:
        raise PresetTargetInvalid("An inbound tag is required")


def validate_reality_security(security: str | None) -> None:
    if security != "reality":
        raise PresetTargetInvalid("REALITY inbound is no longer configured")


def validate_reality_reference(preset_id: str | None, expected_preset_id: str) -> None:
    if preset_id != expected_preset_id:
        raise PresetTargetInvalid("REALITY preset reference mismatch")


def find_inbound(config: dict, tag: str) -> dict:
    matches = [
        inbound for inbound in config.get("inbounds", [])
        if isinstance(inbound, dict) and inbound.get("tag") == tag
    ]
    if len(matches) != 1:
        raise CorePresetError(f"Core requires exactly one inbound matching tag {tag!r}")
    return matches[0]


def _project_reality(inbound: dict, preset_id: str, data: dict) -> None:
    stream = inbound.get("streamSettings") or {}
    if stream.get("security") != "reality":
        raise CorePresetError("REALITY preset requires a REALITY inbound")
    settings = stream.setdefault("realitySettings", {})
    for secret in ("privateKey", "mldsa65Seed", "mldsa65Verify"):
        settings.pop(secret, None)
    settings.update(deepcopy(data))
    settings["waylanePresetId"] = preset_id


def _project_vless(inbound: dict, preset_id: str, data: dict) -> None:
    if inbound.get("protocol") != "vless":
        raise CorePresetError("VLESS Encryption preset requires a VLESS inbound")
    settings = inbound.setdefault("settings", {})
    settings["decryption"] = "none"
    settings["encryption"] = data["encryption"]
    settings["waylanePresetId"] = preset_id


def portable_routing_slot(config: dict) -> dict:
    prior = config.get("routing", {})
    outbounds = config.get("outbounds", [])
    available = [tag for tag, protocol in (("direct", "freedom"), ("block", "blackhole"))
                 if _single_outbound(outbounds, tag, protocol)]
    return {"accepts_rules": isinstance(prior, dict) and (not prior.get("rules") or bool(prior.get("waylanePresetId"))),
            "outbound_tags": available}


def _single_outbound(outbounds: object, tag: str, protocol: str) -> bool:
    if not isinstance(outbounds, list):
        return False
    return [row.get("protocol") for row in outbounds if isinstance(row, dict) and row.get("tag") == tag] == [protocol]


def _portable_routing(config: dict, preset_id: str, rules: list[dict]) -> dict:
    slot = portable_routing_slot(config)
    if not slot["accepts_rules"]:
        raise CorePresetError("Portable routing cannot replace unmanaged Xray rules")
    if {rule["outboundTag"] for rule in rules} - set(slot["outbound_tags"]):
        raise CorePresetError("Portable routing needs the corresponding direct or block Xray outbound")
    return {**config.get("routing", {}), "rules": deepcopy(rules), "waylanePresetId": preset_id}


def project_public_config(config: dict, kind: str, inbound_tag: str, preset_id: str, data: dict) -> dict:
    """Replace inline secret fields with a public projection and ID reference."""
    config = deepcopy(config)
    portable = SHARED_SOURCE_KEY in data
    data = {key: value for key, value in data.items() if key != SHARED_SOURCE_KEY}
    if kind == "routing":
        if inbound_tag != ROUTING_TAG:
            raise CorePresetError("Routing bindings must target the whole core")
        config["routing"] = (_portable_routing(config, preset_id, data["routing"]["rules"]) if portable
                             else {**deepcopy(data["routing"]), "waylanePresetId": preset_id})
        return config
    inbound = find_inbound(config, inbound_tag)
    if kind == "reality":
        _project_reality(inbound, preset_id, data)
    elif kind == "vless":
        _project_vless(inbound, preset_id, data)
    else:
        raise CorePresetError("Unknown binding kind")
    return config
