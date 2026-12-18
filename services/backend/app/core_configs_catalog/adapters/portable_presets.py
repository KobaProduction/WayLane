"""Project portable semantics only into declared BlazeCore-owned targets."""

from app.composable_presets.domain.semantics import (
    PORTABLE_SLOTS,
    PortablePresetError,
    RealityPreset,
    RoutingPreset,
    VlessPreset,
    parse_portable,
)
from app.core_configs_catalog.domain.owner_pointer import native_pointer_node
from app.core_configs_catalog.domain.preset_targets import portable_routing_target, public_native_preset_targets


def _slot_matches(entries: list[dict], pointer: str, field: str) -> bool:
    return any(slot["pointer"] == pointer and slot["field"] == field
               for target in public_native_preset_targets(entries) for slot in target["slots"])


def _ordered_routing(existing: object, material: RoutingPreset) -> list[dict]:
    if not isinstance(existing, list) or not portable_routing_target(existing):
        raise PortablePresetError("Reusable routing needs a listener with an explicit final fallback")
    inserted = [{"conditions": {"domain": list(rule.domains)}, **(
        {"action": "allow", "client_chain": {"protocol": {"type": "direct"}}}
        if rule.action == "direct" else {"action": "block"}
    )} for rule in material.rules]
    # Preserve every original rule's position and precedence; never edit the fallback.
    return [*existing[:-1], *inserted, existing[-1]]


def blaze_projection(entries: list[dict], kind: str, pointer: str, mode: str, value: object) -> object:
    target = PORTABLE_SLOTS.get(kind)
    if target is None or mode != target[2] or not _slot_matches(entries, pointer, target[0]):
        raise PortablePresetError("Reusable block does not support this BlazeCore slot or placement")
    material = parse_portable(kind, value)
    if isinstance(material, RealityPreset):
        return {"private_key": material.private_key, "short_ids": list(material.short_ids)}
    if isinstance(material, VlessPreset):
        return material.decryption
    return _ordered_routing(native_pointer_node(entries, pointer), material)
