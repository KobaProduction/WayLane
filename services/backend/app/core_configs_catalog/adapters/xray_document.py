"""Read the locked shared editor snapshot and bind its managed listeners atomically."""

from datetime import UTC, datetime

from sqlalchemy import and_, delete, insert, or_, select

from app.core_configs_catalog.adapters.document import modern_entries
from app.core_configs_catalog.adapters.preset_bindings import compose_entries, document_bindings
from app.core_configs_catalog.adapters.xray_protection import protect_document, wire_document
from app.core_configs_catalog.domain.owner_pointer import native_pointer_node
from app.core_configs_catalog.domain.portable import XrayProjection, project_xray
from app.db.crud.host import upsert_inbounds
from app.db.models import (
    blazecore_saved_configs as saved,
    node_agent_registrations as registrations,
    node_agent_xray_desired as xray,
    node_agent_xray_managed_inbounds as managed,
    node_xray_document_sources as sources,
)
from app.xray_admission_projection.domain import MAX_MANAGED_INBOUNDS, validate_managed_inbound_baseline
from app.xray_control.domain import InvalidConfiguration, SavedProfile, StateConflict


def _snapshot():
    return select(saved.c.id, saved.c.name, saved.c.revision, saved.c.encrypted_native_config,
                  saved.c.encrypted_xhttp_publications)


def _certificates(entries, bindings):
    certificates = {}
    for binding in bindings:
        deps = binding.get("dependencies") or []
        if binding.get("kind") != "tls-pair" or len(deps) != 1 or deps[0]["kind"] != "tls":
            continue
        target = native_pointer_node(entries, binding["target_pointer"])
        for entry in entries:
            targets = entry.get("protocol", {}).get("tls_targets", {})
            if len(targets) == 1 and next(iter(targets.values())) is target:
                certificates[entry["name"]] = deps[0]["id"]
    return certificates


async def _project(db, row, bindings, *, lock=False) -> XrayProjection:
    try:
        entries = modern_entries(row["encrypted_native_config"])
        if bindings:
            entries = await compose_entries(db, row, bindings, source_entries=entries, document_v1=True, lock=lock)
        certificates = _certificates(entries, bindings)
        return project_xray(entries, limit=MAX_MANAGED_INBOUNDS, certificates=certificates)
    except (ValueError, KeyError, TypeError, AttributeError, IndexError):
        return XrayProjection(None, ({"code": "document", "name": ""},))


def _report(projection: XrayProjection) -> dict:
    return {"xray_compatible": projection.config is not None, "xray_warnings": list(projection.warnings)}


async def annotate_compatibility(db, items) -> None:
    if not items:
        return
    ids = [item["id"] for item in items]
    bindings = await document_bindings(db, ids)
    rows = (await db.execute(_snapshot().where(saved.c.id.in_(ids)))).mappings()
    versions = {(row["id"], row["revision"]): row for row in rows}
    for item in items:
        row = versions.get((item["id"], item["revision"]))
        result = await _project(db, row, bindings.get(item["id"], [])) if row else XrayProjection(None)
        item.update(_report(result))


def _document_nodes(config_id: str):
    node, state = registrations.c, xray.c
    assigned = sources.c.config_id == config_id
    ready = and_(node.status == "approved", state.runtime_status == "running",
                 state.action != "stop", state.applied_generation == state.generation,
                 state.reported_at.is_not(None), state.release_install_operation_id.is_(None))
    link = xray.join(registrations, node.node_uuid == state.node_uuid)
    link = link.outerjoin(sources, and_(sources.c.node_uuid == node.node_uuid, assigned))
    return select(
        node.node_uuid, node.display_name, sources.c.revision.label("source_revision"),
        state.runtime_status, ready.label("ready"),
    ).select_from(link).where(or_(assigned, ready)).order_by(node.display_name, node.node_uuid)


async def document_xray_inventory(db, config_id: str) -> dict | None:
    document = (await db.execute(_snapshot().where(saved.c.id == config_id))).one_or_none()
    if document is None:
        return None
    bindings = await document_bindings(db, [config_id])
    projection = await _project(db, document._mapping, bindings.get(config_id, []))
    compatible = projection.config is not None
    rows = (await db.execute(_document_nodes(config_id))).mappings()
    return {
        "config_id": config_id, "revision": document.revision, "compatible": compatible,
        "nodes": [dict(row) for row in rows if row["source_revision"] is not None or compatible],
    }


async def shared_profile(db, request, validate):
    stmt = _snapshot().where(saved.c.id == request.core, saved.c.archived_at.is_(None)).with_for_update()
    row = (await db.execute(stmt)).one_or_none()
    if row is None or row.revision != request.revision:
        raise StateConflict("Configuration revision changed")
    bindings = await document_bindings(db, [request.core])
    config = (await _project(db, row._mapping, bindings.get(request.core, []), lock=True)).config
    if not config:
        raise InvalidConfiguration("Configuration contains options unsupported by Xray")
    validate_managed_inbound_baseline(config, _managed_tags(config))
    public = protect_document(request.node, config)
    try:
        await wire_document(db, request.node, public)
    except ValueError as exc:
        raise InvalidConfiguration("Could not resolve Xray document resources") from exc
    return SavedProfile(row.id, row.name, public, validate(request.image, public), row.revision)


def _managed_tags(config):
    return [entry["tag"] for entry in config["inbounds"] if entry["settings"].get("clients") == []]


async def bind_document(db, node, queued):
    if queued.preserve_document:
        return
    await db.execute(delete(sources).where(sources.c.node_uuid == node))
    if not isinstance(queued.source, str):
        return
    await db.execute(insert(sources).values(node_uuid=node, config_id=queued.source, revision=queued.revision))
    tags = _managed_tags(queued.config)
    await db.execute(delete(managed).where(managed.c.node_uuid == node))
    if not tags:
        return
    await upsert_inbounds(db, tags)
    await db.execute(insert(managed), [
        {"node_uuid": node, "inbound_tag": tag, "created_at": datetime.now(UTC)} for tag in tags
    ])
