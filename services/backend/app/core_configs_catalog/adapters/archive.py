"""Archive only catalog entries with no linked subscriptions. Runtime state stays intact."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import String, cast, literal, or_, select, union_all, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_native_gate.adapters.document import decode_native_entries
from app.core_configs_catalog.adapters.document import is_document_source, modern_entries
from app.core_configs_catalog.adapters.native_json_view import protected_document_v1, protected_json_document
from app.core_configs_catalog.adapters.preset_bindings import compiled_saved_entries
from app.db.base import begin_immediate_if_sqlite
from app.db.crud.core import active_numeric_cores
from app.db.models import (
    CoreConfig,
    ProxyInbound,
    blazecore_saved_configs as saved,
    inbounds_groups_association as inbound_groups,
    node_agent_blazecore_groups as node_groups,
    node_agent_blazecore_profiles as profiles,
    node_agent_xray_desired as desired,
    node_agent_xray_managed_inbounds as managed,
    node_xray_document_sources as sources,
    subscriptions_groups_association as memberships,
)


async def archived_page(db: AsyncSession, offset: int, limit: int) -> dict:
    def metadata(columns, engine):
        return select(
            cast(columns.id, String(36)).label("id"), columns.name, literal(engine).label("engine"),
            columns.revision, columns.archived_at,
        ).where(columns.archived_at.is_not(None))

    xray = metadata(CoreConfig.__table__.c, "xray").where(active_numeric_cores())
    records = union_all(xray, metadata(saved.c, "blazecore")).subquery()
    stmt = select(records).order_by(records.c.archived_at.desc(), records.c.id).offset(offset).limit(limit + 1)
    rows = (await db.execute(stmt)).mappings().all()
    return {"items": [dict(row) for row in rows[:limit]], "next_offset": offset + limit if len(rows) > limit else None}


def catalog_target(engine, identifier):
    if engine == "blazecore":
        return saved, saved.c.id == str(UUID(identifier))
    if engine != "xray" or not identifier.isdecimal() or not 0 < int(identifier) < 2**63:
        raise ValueError("Invalid configuration ID")
    return CoreConfig.__table__, (CoreConfig.id == int(identifier)) & active_numeric_cores()


async def archived_document(db: AsyncSession, engine: str, identifier: str) -> dict | None:
    table, target = catalog_target(engine, identifier)
    stmt = select(table).where(target, table.c.archived_at.is_not(None))
    row = (await db.execute(stmt)).mappings().one_or_none()
    if row is None:
        return None
    if engine == "xray":
        return row["config"]
    ciphertext = row["encrypted_native_config"]
    if is_document_source(ciphertext):
        return protected_document_v1(modern_entries(ciphertext), row["id"], row["revision"])
    entries = decode_native_entries(ciphertext)
    return {"entries": protected_json_document(entries, row["id"], row["revision"])}


async def _xray_tags(db, row):
    tags = {entry["tag"] for entry in row["config"].get("inbounds", []) if entry.get("tag")}
    fallbacks = select(ProxyInbound.tag).where(ProxyInbound.tag.contains("<=>"))
    for tag in await db.scalars(fallbacks):
        child, _, parent = tag.partition("<=>")
        if child in tags and parent in tags:
            tags.add(tag)
    return tags


async def _saved_tags(db, row):
    modern = is_document_source(row["encrypted_native_config"])
    entries = await compiled_saved_entries(db, row, document_v1=modern)
    tags = {entry["name"] for entry in entries if "name" in entry}
    snapshots = select(profiles.c.native_summary).where(profiles.c.source_config_id == row["id"])
    for summary in await db.scalars(snapshots):
        tags.update((summary or {}).get("names", []))
    return tags


def _node_memberships(identifier):
    assigned = profiles.join(node_groups, (profiles.c.node_uuid == node_groups.c.node_uuid)
                             & (profiles.c.generation == node_groups.c.generation))
    return select(node_groups.c.group_id).select_from(assigned).where(profiles.c.source_config_id == identifier)


async def _linked(db, engine, row):
    if engine == "xray":
        tags = await _xray_tags(db, row)
        nodes = select(desired.c.node_uuid).where(desired.c.source_core_id == row["id"])
    else:
        tags = await _saved_tags(db, row)
        nodes = select(sources.c.node_uuid).where(sources.c.config_id == row["id"])
    deployed = select(managed.c.inbound_tag).where(managed.c.node_uuid.in_(nodes))
    tagged = or_(ProxyInbound.tag.in_(tags), ProxyInbound.tag.in_(deployed))
    groups = select(inbound_groups.c.group_id).join(ProxyInbound, ProxyInbound.id == inbound_groups.c.inbound_id).where(tagged)
    if engine == "blazecore":
        groups = union_all(groups, _node_memberships(row["id"]))
    return select(1).select_from(memberships).where(memberships.c.groups_id.in_(groups)).exists()


async def _change(db, table, target, row, archive):
    stmt = update(table).where(target, table.c.revision == row["revision"])
    if archive:
        linked = await _linked(db, "blazecore" if table is saved else "xray", row)
        stmt = stmt.where(table.c.archived_at.is_(None), ~linked)
    else:
        stmt = stmt.where(table.c.archived_at.is_not(None))
    result = await db.execute(stmt.values(archived_at=datetime.now(UTC) if archive else None))
    if result.rowcount != 1:
        await db.rollback()
        return "linked" if archive else "changed"
    await db.commit()
    return "ok"


async def change_archive(db: AsyncSession, engine: str, identifier: str, archive: bool) -> str:
    await begin_immediate_if_sqlite(db)
    try:
        table, target = catalog_target(engine, identifier)
        row = (await db.execute(select(table).where(target).with_for_update())).mappings().one_or_none()
        if row is None:
            return "missing"
        if (row["archived_at"] is not None) == archive:
            return "ok"
        return await _change(db, table, target, row, archive)
    except (ValueError, KeyError, TypeError, AttributeError):
        await db.rollback()
        return "unavailable"


async def archive_allowed(db: AsyncSession, engine: str, identifier: str) -> bool | None:
    try:
        table, target = catalog_target(engine, identifier)
        stmt = select(table).where(target, table.c.archived_at.is_(None))
        row = (await db.execute(stmt)).mappings().one_or_none()
        if row is None:
            return None
        return not await db.scalar(select(await _linked(db, engine, row)))
    except (ValueError, KeyError, TypeError, AttributeError):
        return None


async def catalog_options(db: AsyncSession, engine: str, identifier: str) -> dict | None:
    try:
        table, target = catalog_target(engine, identifier)
    except ValueError:
        return None
    c = table.c
    row = (await db.execute(select(c.name, c.archived_at, c.show_in_hosts).where(target))).one_or_none()
    if row is None:
        return None
    if row.archived_at is not None:
        return {"name": row.name, "archived": True}
    return {"name": row.name, "archived": False, "show_in_hosts": row.show_in_hosts}


async def set_host_visibility(db: AsyncSession, engine: str, identifier: str, enabled: bool) -> bool:
    try:
        table, target = catalog_target(engine, identifier)
    except ValueError:
        return False
    stmt = update(table).where(target, table.c.archived_at.is_(None)).values(show_in_hosts=enabled)
    result = await db.execute(stmt)
    await db.commit()
    return result.rowcount == 1
