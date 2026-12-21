"""Source-aware inbound choices for host editing, rendering and group membership."""

from typing import NamedTuple

from sqlalchemy import String, cast, func, literal, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog.adapters.preset_bindings import compose_entries, document_bindings
from app.core_configs_catalog.adapters.scoped_grants import managed_tags, scoped_vless_listener
from app.core_configs_catalog.adapters.wireguard_inventory import deployed_interfaces
from app.db.crud.core import active_numeric_cores
from app.db.models import (
    CoreConfig,
    blazecore_saved_configs as saved,
    node_agent_blazecore_desired as blaze,
    node_agent_blazecore_profiles as profiles,
    node_agent_registrations as registrations,
    node_agent_xray_desired as xray,
    node_agent_xray_managed_inbounds as managed,
    node_xray_document_sources as sources,
)


def _assigned(table):
    approved = select(registrations.c.node_uuid).where(registrations.c.status == "approved")
    return (table.c.action != "stop") & table.c.node_uuid.in_(approved)


class HostSource(NamedTuple):
    kind: str
    key: str
    revision: int
    tag: str | None
    node: str | None


def _native_sources():
    native = profiles.join(blaze, (profiles.c.node_uuid == blaze.c.node_uuid)
                           & (profiles.c.generation == blaze.c.generation))
    linked = native.join(saved, saved.c.id == profiles.c.source_config_id)
    revision = func.coalesce(profiles.c.source_config_revision, profiles.c.revision)
    return select(literal("native"), saved.c.id, revision, literal(None, String), profiles.c.node_uuid).select_from(linked).where(
        saved.c.archived_at.is_(None), _assigned(blaze),
    )


def _projected_sources():
    linked = saved.join(sources, saved.c.id == sources.c.config_id)
    linked = linked.join(xray, xray.c.node_uuid == sources.c.node_uuid)
    linked = linked.outerjoin(managed, managed.c.node_uuid == sources.c.node_uuid)
    return select(literal("document"), saved.c.id, sources.c.revision, managed.c.inbound_tag, xray.c.node_uuid).select_from(linked).where(
        saved.c.archived_at.is_(None), _assigned(xray),
    )


def _numeric_sources():
    linked = CoreConfig.__table__.join(xray, xray.c.source_core_id == CoreConfig.id)
    return select(literal("xray"), cast(CoreConfig.id, String(36)), xray.c.generation, literal(None, String), xray.c.node_uuid).select_from(
        linked,
    ).where(active_numeric_cores(), CoreConfig.archived_at.is_(None), _assigned(xray))


def _external_sources():
    numeric = select(
        literal("external-xray"), cast(CoreConfig.id, String(36)), CoreConfig.revision, literal(None, String), literal(None, String),
    ).where(active_numeric_cores(), CoreConfig.archived_at.is_(None), CoreConfig.show_in_hosts)
    documents = select(literal("external"), saved.c.id, saved.c.revision, literal(None, String), literal(None, String)).where(
        saved.c.archived_at.is_(None), saved.c.show_in_hosts,
    )
    return numeric, documents


async def host_sources(db: AsyncSession) -> frozenset[HostSource]:
    """Attached snapshots take precedence over external publication of the same draft."""
    query = union_all(_numeric_sources(), _native_sources(), _projected_sources(), *_external_sources())
    rows = {HostSource(*row) for row in await db.execute(query)}
    assigned = {row.key for row in rows if row.kind in {"native", "document", "xray"}}
    return frozenset(row for row in rows if not row.kind.startswith("external") or row.key not in assigned)


async def active_xray_ids(db: AsyncSession) -> set[int]:
    stmt = select(CoreConfig.id).where(active_numeric_cores(), CoreConfig.archived_at.is_(None))
    return set(await db.scalars(stmt))


def _managed_nodes():
    joined = managed.outerjoin(xray, xray.c.node_uuid == managed.c.node_uuid)
    joined = joined.outerjoin(CoreConfig, CoreConfig.id == xray.c.source_core_id)
    joined = joined.outerjoin(sources, sources.c.node_uuid == managed.c.node_uuid)
    joined = joined.outerjoin(saved, saved.c.id == sources.c.config_id)
    return select(managed.c.inbound_tag).select_from(joined).where(
        CoreConfig.archived_at.is_(None), saved.c.archived_at.is_(None),
    ).distinct()


async def _saved_group_tags(db: AsyncSession) -> set[str]:
    documents = select(saved.c.id, saved.c.encrypted_native_config, saved.c.encrypted_xhttp_publications)
    rows = (await db.execute(documents.where(saved.c.archived_at.is_(None)))).mappings().all()
    bindings = await document_bindings(db, [row["id"] for row in rows])
    names = set()
    for row in rows:
        linked = bindings.get(row["id"])
        if not linked:
            names.update(managed_tags(row["encrypted_native_config"]))
            continue
        try:
            entries = await compose_entries(db, row, linked, document_v1=True, lock=False)
        except (ValueError, KeyError, TypeError):
            continue
        names.update(entry["name"] for entry in entries if scoped_vless_listener(entry))
    return names


async def shared_inbound_names(db: AsyncSession) -> set[str]:
    names = await _saved_group_tags(db)
    names.update(entry["interface_name"] for entry in await deployed_interfaces(db))
    names.update(await db.scalars(_managed_nodes()))
    attached = profiles.outerjoin(saved, profiles.c.source_config_id == saved.c.id)
    deployed = select(profiles.c.encrypted_native_config).select_from(attached).where(saved.c.archived_at.is_(None))
    for ciphertext in await db.scalars(deployed):
        names.update(managed_tags(ciphertext))
    return names
