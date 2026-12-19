"""Read the selected configuration of each server without loading documents or credentials."""

from sqlalchemy import String, and_, cast, func, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_control.domain import confirmed_archive_view, confirmed_official_version
from app.db.models import (
    CoreConfig,
    blazecore_saved_configs as saved,
    node_agent_blazecore_desired as blaze,
    node_agent_blazecore_profiles as profile,
    node_agent_xray_desired as xray,
    node_xray_document_sources as sources,
)


def _runtime(table, engine):
    state = table.c
    return (state.node_uuid, literal(engine).label("engine"), state.action, state.generation,
            state.applied_generation, state.runtime_status, state.reported_at)


def _xray():
    joined = xray.outerjoin(CoreConfig, CoreConfig.id == xray.c.source_core_id)
    joined = joined.outerjoin(sources, sources.c.node_uuid == xray.c.node_uuid)
    joined = joined.outerjoin(saved, saved.c.id == sources.c.config_id)
    return select(
        *_runtime(xray, "xray"), xray.c.image_version,
        func.coalesce(cast(xray.c.source_core_id, String), saved.c.id).label("config_id"),
        func.coalesce(CoreConfig.name, saved.c.name).label("name"), sources.c.revision.label("profile_revision"),
    ).select_from(joined)


def _blaze():
    current = and_(profile.c.node_uuid == blaze.c.node_uuid, profile.c.generation == blaze.c.generation)
    joined = blaze.outerjoin(profile, current).outerjoin(saved, saved.c.id == profile.c.source_config_id)
    return select(
        *_runtime(blaze, "blazecore"), blaze.c.image, blaze.c.config,
        profile.c.source_config_id.label("config_id"), saved.c.name, profile.c.revision.label("profile_revision"),
    ).select_from(joined)


async def server_assignments(db: AsyncSession):
    """Include stop commands and old dual-engine servers so the operator can resolve conflicts."""
    result = []
    for row in (await db.execute(_xray())).mappings():
        item = dict(row)
        version = item.pop("image_version")
        running = row["runtime_status"] == "running" and row["generation"] == row["applied_generation"]
        item["core_version"] = version if running and row["reported_at"] else None
        result.append(item)
    for row in (await db.execute(_blaze())).mappings():
        archive = confirmed_archive_view(row)
        version = archive["reported_version"] if archive else confirmed_official_version(row)
        item = {key: value for key, value in row.items() if key not in {"image", "config"}}
        result.append(dict(item, core_version=version))
    return result
