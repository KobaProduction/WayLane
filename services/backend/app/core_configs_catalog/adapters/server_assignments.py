"""Read the selected configuration of each server without loading documents or credentials."""

from sqlalchemy import String, and_, cast, func, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_control.domain import confirmed_archive_view, confirmed_official_version, failed_initial_install
from app.blazecore_control.domain.official import decode_official_config
from app.db.core_occupancy import SWITCH_RESULTS
from app.db.models import (
    CoreConfig,
    blazecore_saved_configs as saved,
    node_agent_blazecore_desired as blaze,
    node_agent_blazecore_profiles as profile,
    node_agent_xray_desired as xray,
    node_core_commands as commands,
    node_xray_document_sources as sources,
)
from app.xray_control.domain import failed_initial_install as failed_xray_install


def _runtime(table, engine):
    state = table.c
    return (state.node_uuid, literal(engine).label("engine"), state.action, state.generation,
            state.applied_generation, state.runtime_status, state.reported_at)


def _xray():
    joined = xray.outerjoin(CoreConfig, CoreConfig.id == xray.c.source_core_id)
    joined = joined.outerjoin(sources, sources.c.node_uuid == xray.c.node_uuid)
    joined = joined.outerjoin(saved, saved.c.id == sources.c.config_id)
    return select(
        *_runtime(xray, "xray"), xray.c.image_version, xray.c.last_error,
        func.coalesce(cast(xray.c.source_core_id, String), saved.c.id).label("config_id"),
        func.coalesce(CoreConfig.name, saved.c.name).label("name"), sources.c.revision.label("profile_revision"),
    ).select_from(joined)


def _blaze():
    current = and_(profile.c.node_uuid == blaze.c.node_uuid, profile.c.generation == blaze.c.generation)
    joined = blaze.outerjoin(profile, current).outerjoin(saved, saved.c.id == profile.c.source_config_id)
    return select(
        *_runtime(blaze, "blazecore"), blaze.c.image, blaze.c.config, blaze.c.last_error,
        profile.c.source_config_revision, profile.c.source_config_id.label("config_id"), saved.c.name, profile.c.revision.label("profile_revision"),
    ).select_from(joined)


def _xray_assignment(row):
    item = dict(row)
    if item.pop("last_error") == "switch_detached":
        item["reinstall_required"] = True
    if failed_xray_install(row):
        item["retry_install"] = True
    version = item.pop("image_version")
    installed = row["runtime_status"] in {"running", "disabled"} and row["generation"] == row["applied_generation"]
    item["requested_version"] = version if row["action"] != "stop" else None
    item["core_version"] = version if installed and row["reported_at"] else None
    return item


async def server_assignments(db: AsyncSession):
    """Include stop commands and old dual-engine servers so the operator can resolve conflicts."""
    result = []
    for row in (await db.execute(_xray())).mappings():
        result.append(_xray_assignment(row))
    for row in (await db.execute(_blaze())).mappings():
        archive = confirmed_archive_view(row)
        version = archive["reported_version"] if archive else confirmed_official_version(row)
        item = {key: value for key, value in row.items() if key not in {"image", "config", "last_error"}}
        if row["last_error"] == "switch_detached":
            item["reinstall_required"] = True
        requested = decode_official_config(row.get("config"))
        result.append(dict(item, core_version=version, requested_version=requested.version if requested else None,
                           retry_install=failed_initial_install(row)))
    await _attach_switches(db, result)
    return result


async def _attach_switches(db, assignments):
    fields = commands.c
    query = select(fields.node_uuid, fields.engine, fields.status, fields.operation_id).where(
        fields.operation == "switch", fields.status.not_in(SWITCH_RESULTS))
    active = {row.node_uuid: {"engine": row.engine, "status": row.status, "operation_id": row.operation_id} for row in await db.execute(query)}
    for item in assignments:
        if operation := active.get(item["node_uuid"]):
            item["switch"] = operation
