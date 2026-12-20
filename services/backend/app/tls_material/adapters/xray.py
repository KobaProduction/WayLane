"""Resolve catalog IDs only in the transient Xray server configuration."""

import json
from uuid import UUID

from sqlalchemy import Text, cast, select

from app.db.models import CoreConfig, node_agent_xray_desired as desired
from app.db.tls import tls_presets
from app.tls_material.adapters.vault import decrypt_private_key

REFERENCE = "waylaneTlsPresetId"
PRIVATE_TLS_CAPABILITY = "xray.private-tls.v1"


def _certificates(inbound, *, active_only):
    stream = inbound.get("streamSettings") if isinstance(inbound, dict) else None
    if not isinstance(stream, dict) or (active_only and stream.get("security") != "tls"):
        return []
    settings = stream.get("tlsSettings")
    items = settings.get("certificates") if isinstance(settings, dict) else None
    return items if isinstance(items, list) else []


def supports_private_tls(config, capabilities):
    """Inline certificates require a Node that extracts keys before persisting state."""
    if PRIVATE_TLS_CAPABILITY in capabilities or not config:
        return True
    return not any(
        "key" in pair or REFERENCE in pair
        for _, pair in _certificate_slots(config, active_only=False)
    )


def _certificate_slots(config, *, active_only):
    if isinstance(config, str):
        config = json.loads(config)
    if not isinstance(config, dict) or not isinstance(config.get("inbounds"), list):
        return
    for inbound in config["inbounds"]:
        for item in _certificates(inbound, active_only=active_only):
            if isinstance(item, dict):
                yield inbound.get("tag", ""), item


def _references(config):
    for tag, item in _certificate_slots(config, active_only=True):
        if REFERENCE in item:
            yield tag, item


def certificate_ids(config) -> set[str]:
    return {item[REFERENCE] for _, item in _references(config) if isinstance(item[REFERENCE], str)}


async def validate_references(db, config):
    ids = set()
    for _, item in _references(config):
        identifier = item[REFERENCE]
        if set(item) != {REFERENCE} or not isinstance(identifier, str) or str(UUID(identifier)) != identifier:
            raise ValueError("Invalid TLS certificate reference")
        ids.add(identifier)
    if ids:
        query = select(tls_presets.c.id).where(tls_presets.c.id.in_(ids)).order_by(tls_presets.c.id)
        if set(await db.scalars(query.with_for_update(read=True))) != ids:
            raise ValueError("TLS certificate does not exist")


async def hydrate_certificates(db, config):
    ids = certificate_ids(config)
    if not ids:
        return
    fields = tls_presets.c
    query = select(fields.id, fields.certificate_pem, fields.encrypted_private_key).where(fields.id.in_(ids))
    pairs = {key: (cert, encrypted) for key, cert, encrypted in await db.execute(query)}
    for _, item in _references(config):
        if set(item) != {REFERENCE} or item[REFERENCE] not in pairs:
            raise ValueError("TLS certificate unavailable")
        certificate, private_key = pairs[item.pop(REFERENCE)]
        item.update(certificate=certificate.splitlines(), key=decrypt_private_key(private_key).splitlines())


async def certificate_versions(db, config):
    ids = certificate_ids(config)
    if not ids:
        return ()
    fields = tls_presets.c
    rows = await db.execute(select(fields.id, fields.revision).where(fields.id.in_(ids)))
    revisions = dict(rows.all())
    if ids != revisions.keys():
        raise ValueError("TLS certificate unavailable")
    return tuple(sorted((tag, item[REFERENCE], revisions[item[REFERENCE]]) for tag, item in _references(config)))


async def uses_certificate(db, preset_id):
    for field in (CoreConfig.config, desired.c.config):
        for config in await db.scalars(select(field).where(cast(field, Text).contains(preset_id))):
            if preset_id in certificate_ids(config):
                return True
    return False
