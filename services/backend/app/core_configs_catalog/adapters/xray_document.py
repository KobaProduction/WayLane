"""Read the locked shared editor snapshot and bind its managed listeners atomically."""

from datetime import UTC, datetime

from sqlalchemy import delete, insert, select

from app.core_configs_catalog.adapters.document import modern_entries
from app.core_configs_catalog.domain.portable import compile_xray
from app.db.composable_presets import blazecore_preset_bindings as presets
from app.db.crud.host import upsert_inbounds
from app.db.models import (
    blazecore_saved_configs as saved,
    node_agent_xray_managed_inbounds as managed,
    node_xray_document_sources as sources,
)
from app.xray_admission_projection.domain import MAX_MANAGED_INBOUNDS, validate_managed_inbound_baseline
from app.xray_control.domain import InvalidConfiguration, SavedProfile, StateConflict


def _snapshot():
    has_presets = select(presets.c.block_id).where(presets.c.config_id == saved.c.id).exists()
    return select(saved.c.id, saved.c.name, saved.c.revision, saved.c.encrypted_native_config,
                  saved.c.encrypted_xhttp_publications, has_presets.label("presets"))


def _project(row) -> dict | None:
    if row.presets or row.encrypted_xhttp_publications:
        return None
    try:
        entries = modern_entries(row.encrypted_native_config)
        return compile_xray(entries, limit=MAX_MANAGED_INBOUNDS)
    except (ValueError, KeyError, TypeError, AttributeError, IndexError):
        return None


async def annotate_compatibility(db, items) -> None:
    if not items:
        return
    stmt = _snapshot().where(saved.c.id.in_([item["id"] for item in items]))
    versions = {row.id: row.revision for row in await db.execute(stmt) if _project(row)}
    for item in items:
        item["xray_compatible"] = versions.get(item["id"]) == item["revision"]


async def shared_profile(db, request, validate):
    stmt = _snapshot().where(saved.c.id == request.core).with_for_update()
    row = (await db.execute(stmt)).one_or_none()
    if row is None or row.revision != request.revision:
        raise StateConflict("Configuration revision changed")
    config = _project(row)
    if not config:
        raise InvalidConfiguration("Configuration contains options unsupported by Xray")
    validate_managed_inbound_baseline(config, [entry["tag"] for entry in config["inbounds"]])
    return SavedProfile(row.id, row.name, config, validate(request.image, config), row.revision)


async def bind_document(db, node, queued):
    if queued.preserve_document:
        return
    await db.execute(delete(sources).where(sources.c.node_uuid == node))
    if not isinstance(queued.source, str):
        return
    await db.execute(insert(sources).values(node_uuid=node, config_id=queued.source, revision=queued.revision))
    tags = [entry["tag"] for entry in queued.config["inbounds"]]
    await upsert_inbounds(db, tags)
    await db.execute(delete(managed).where(managed.c.node_uuid == node))
    await db.execute(insert(managed), [
        {"node_uuid": node, "inbound_tag": tag, "created_at": datetime.now(UTC)} for tag in tags
    ])
