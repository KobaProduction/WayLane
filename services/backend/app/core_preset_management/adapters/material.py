"""Validate managed Xray presets and hydrate transient configurations."""

import json
from copy import deepcopy

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_preset_management.domain import (
    SHARED_SOURCE_KEY,
    CorePresetError,
    CorePresetManagementError,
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
from app.tls_material.adapters.xray import hydrate_certificates, validate_references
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


def preset_material(kind: str, payload: dict) -> tuple[dict, dict | None]:
    if kind == "reality":
        return _reality_preset(payload)
    if kind == "vless":
        return _vless_preset(payload)
    if kind == "routing":
        return {"routing": validate_preset_routing(payload.get("routing"))}, None
    raise CorePresetError("Unsupported preset kind")


def build_preset(kind: str, payload: dict) -> tuple[dict, str | None]:
    """Return public metadata and encrypted secret; never return raw private material."""
    public, secret = preset_material(kind, payload)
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


def _hydrate_reality_binding(config: dict, tag: str, preset_id: str, secret: dict) -> None:
    inbound = find_inbound(config, tag)
    settings = (inbound.get("streamSettings") or {}).get("realitySettings") or {}
    if settings.get("waylanePresetId") != preset_id:
        raise CorePresetError("REALITY preset reference mismatch")
    settings.pop("waylanePresetId", None)
    settings.pop("publicKey", None)
    settings.update(secret)


def _hydrate_vless_binding(config: dict, tag: str, preset_id: str, secret: dict) -> None:
    inbound = find_inbound(config, tag)
    settings = inbound.get("settings") or {}
    if settings.get("waylanePresetId") != preset_id:
        raise CorePresetError("VLESS preset reference mismatch")
    settings.pop("waylanePresetId", None)
    settings["decryption"] = secret["decryption"]


def _hydrate_routing(config: dict, preset_id: str, public: dict) -> None:
    routing = config.get("routing", {})
    if routing.get("waylanePresetId") != preset_id:
        raise CorePresetError("Routing preset reference mismatch")
    if SHARED_SOURCE_KEY in public:
        if routing.get("rules") != public["routing"]["rules"]:
            raise CorePresetError("Pinned reusable routing projection changed")
        routing.pop("waylanePresetId")
    else:
        config["routing"] = deepcopy(public["routing"])


async def _secret_for_binding(db: AsyncSession, kind: str, public: dict, sealed: str | None) -> dict | None:
    if SHARED_SOURCE_KEY not in public:
        return None if kind == "routing" else json.loads(decrypt_private_key(sealed))
    from .portable import verified_portable_material

    try:
        return await verified_portable_material(db, kind, public, sealed)
    except (CorePresetManagementError, TlsPresetError) as exc:
        raise CorePresetError("Pinned reusable preset material is stale or unavailable") from exc


async def _hydrate_binding(db: AsyncSession, config: dict, binding) -> None:
    tag, kind, preset_id, public, encrypted = binding
    secret = await _secret_for_binding(db, kind, public, encrypted)
    if kind == "routing":
        _hydrate_routing(config, preset_id, public)
    elif kind == "reality" and secret is not None:
        _hydrate_reality_binding(config, tag, preset_id, secret)
    elif kind == "vless" and secret is not None:
        _hydrate_vless_binding(config, tag, preset_id, secret)
    else:
        raise CorePresetError("Unsupported or missing core preset material")


async def hydrate_core_preset_config(db: AsyncSession, raw_config: str, core_id: int) -> str:
    """Materialize server secrets for the Node or the owner’s transient preview."""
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
        await _hydrate_binding(db, config, binding)
    return json.dumps(config)


async def render_editor_config(db: AsyncSession, config: dict, core_id: int | None) -> dict:
    document = deepcopy(config)
    if core_id is not None:
        projected = await project_bound_core_config(db, core_id, document)
        document = json.loads(await hydrate_core_preset_config(db, json.dumps(projected), core_id))
    await validate_references(db, document)
    await hydrate_certificates(db, document)
    return document
