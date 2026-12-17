"""Validate managed Xray presets and hydrate only the node-facing payload."""

import json
from copy import deepcopy

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_preset_management.domain import (
    CorePresetError,
    VlessMaterialShape,
    find_inbound,
    project_public_config,
    validate_preset_routing,
    validate_reality_material,
    validate_vless_pair,
)
from app.core_runtime.adapters.keypair import get_x25519_public_key
from app.core_runtime.domain.credentials import validate_mldsa65_seed, validate_mldsa65_verify
from app.db.core_presets import core_preset_bindings, core_presets
from app.tls_material.adapters.vault import decrypt_private_key, encrypt_private_key
from app.tls_material.domain import TlsPresetError


def _vless_material_shape(value: str) -> VlessMaterialShape:
    handshake = value.startswith("mlkem768x25519plus.")
    return VlessMaterialShape(
        bool(value) and value != "none", handshake, value.split(".", 2)[1] if handshake else "", len(value)
    )


def _reality_preset(payload: dict) -> tuple[dict, dict]:
    private_key = str(payload.get("private_key") or "").strip()
    if not private_key:
        raise CorePresetError("REALITY private_key is required")
    try:
        public_key = get_x25519_public_key(private_key)
    except Exception as exc:
        raise CorePresetError("Invalid REALITY private key") from exc
    short_ids = payload.get("short_ids", [])
    seed, verify = payload.get("mldsa65_seed") or "", payload.get("mldsa65_verify") or ""
    validate_reality_material(public_key, payload.get("public_key"), short_ids, has_seed=bool(seed), has_verify=bool(verify))
    if seed:
        validate_mldsa65_seed(seed)
    if verify:
        validate_mldsa65_verify(verify)
    secret = {"privateKey": private_key, **({"mldsa65Seed": seed} if seed else {})}
    public = {"publicKey": public_key, "shortIds": short_ids, **({"mldsa65Verify": verify} if verify else {})}
    return public, secret


def _vless_preset(payload: dict) -> tuple[dict, dict]:
    decrypt = str(payload.get("decryption") or "").strip()
    encrypt = str(payload.get("encryption") or "").strip()
    validate_vless_pair(_vless_material_shape(decrypt), _vless_material_shape(encrypt))
    return {"encryption": encrypt}, {"decryption": decrypt}


def build_preset(kind: str, payload: dict) -> tuple[dict, str | None]:
    """Return public metadata and encrypted secret; never return raw private material."""
    if kind == "reality":
        public, secret = _reality_preset(payload)
    elif kind == "vless":
        public, secret = _vless_preset(payload)
    elif kind == "routing":
        public, secret = {"routing": validate_preset_routing(payload.get("routing"))}, None
    else:
        raise CorePresetError("Unsupported preset kind")
    try:
        encrypted = encrypt_private_key(json.dumps(secret)) if secret is not None else None
    except TlsPresetError as exc:
        raise CorePresetError(str(exc)) from exc
    return public, encrypted


async def project_bound_core_config(db: AsyncSession, core_id: int, config: dict) -> dict:
    """Prevent core edits reintroducing inline secrets or breaking bound refs."""
    rows = (await db.execute(
        select(core_preset_bindings.c.kind, core_preset_bindings.c.inbound_tag,
               core_presets.c.id, core_presets.c.public_data)
        .select_from(core_preset_bindings.join(core_presets, core_preset_bindings.c.preset_id == core_presets.c.id))
        .where(core_preset_bindings.c.core_id == core_id)
    )).all()
    for kind, tag, preset_id, public in rows:
        config = project_public_config(config, kind, tag, preset_id, public)
    return config


def _hydrate_reality_binding(config: dict, tag: str, preset_id: str, encrypted: str) -> None:
    inbound = find_inbound(config, tag)
    settings = (inbound.get("streamSettings") or {}).get("realitySettings") or {}
    if settings.get("waylanePresetId") != preset_id:
        raise CorePresetError("REALITY preset reference mismatch")
    secret = json.loads(decrypt_private_key(encrypted))
    settings.pop("waylanePresetId", None)
    settings.pop("publicKey", None)
    settings.update(secret)


def _hydrate_vless_binding(config: dict, tag: str, preset_id: str, encrypted: str) -> None:
    inbound = find_inbound(config, tag)
    settings = inbound.get("settings") or {}
    if settings.get("waylanePresetId") != preset_id:
        raise CorePresetError("VLESS preset reference mismatch")
    secret = json.loads(decrypt_private_key(encrypted))
    settings.pop("waylanePresetId", None)
    settings["decryption"] = secret["decryption"]


def _hydrate_binding(config: dict, binding) -> None:
    tag, kind, preset_id, public, encrypted = binding
    if kind == "routing":
        if config.get("routing", {}).get("waylanePresetId") != preset_id:
            raise CorePresetError("Routing preset reference mismatch")
        config["routing"] = deepcopy(public["routing"])
    elif kind == "reality":
        _hydrate_reality_binding(config, tag, preset_id, encrypted)
    elif kind == "vless":
        _hydrate_vless_binding(config, tag, preset_id, encrypted)
    else:
        raise CorePresetError("Unsupported core preset binding")


async def hydrate_core_preset_config(db: AsyncSession, raw_config: str, core_id: int) -> str:
    """Materialize server secrets only inside the private authenticated Node frame."""
    rows = (await db.execute(
        select(core_preset_bindings.c.inbound_tag, core_preset_bindings.c.kind, core_presets.c.id,
               core_presets.c.public_data, core_presets.c.encrypted_secret)
        .select_from(core_preset_bindings.join(core_presets, core_preset_bindings.c.preset_id == core_presets.c.id))
        .where(core_preset_bindings.c.core_id == core_id)
    )).all()
    if not rows:
        return raw_config
    config = json.loads(raw_config)
    for binding in rows:
        _hydrate_binding(config, binding)
    return json.dumps(config)
