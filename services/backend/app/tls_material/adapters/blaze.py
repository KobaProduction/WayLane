"""Track only the TLS slots in the deployed document, independently of later edits."""

from sqlalchemy import select, update

from app.db.composable_presets import blazecore_preset_bindings as bindings, composable_preset_blocks as blocks
from app.db.models import blazecore_saved_configs as saved, node_agent_blazecore_profiles as profiles


async def deployment_references(db, config_id, revision):
    if not config_id:
        return []
    query = select(bindings.c.target_pointer, blocks.c.dependencies).select_from(
        bindings.join(blocks).join(saved, saved.c.id == bindings.c.config_id)
    ).where(
        bindings.c.config_id == config_id, saved.c.revision == revision,
        bindings.c.insertion_mode == "merge", blocks.c.kind == "tls-pair",
    )
    return [
        {"id": deps[0]["id"], "pointer": pointer}
        for pointer, deps in await db.execute(query)
        if len(deps) == 1 and deps[0]["kind"] == "tls"
    ]


async def referenced_profiles(db, preset):
    fields = profiles.c
    query = select(fields.node_uuid, fields.tls_references, fields.revision).where(
        fields.source_config_id.is_not(None), fields.tls_references.is_not(None),
    ).order_by(fields.node_uuid)
    if db.get_bind().dialect.name in {"mysql", "mariadb"}:
        query = query.with_for_update()
    targets = []
    for node, refs, revision in await db.execute(query):
        if any(ref["id"] == preset for ref in refs or []):
            targets.append((node, revision))
    return targets


async def stage_blaze(db, preset, now):
    count = 0
    for node, revision in await referenced_profiles(db, preset):
        changed = await db.execute(update(profiles).where(
            profiles.c.node_uuid == node, profiles.c.revision == revision,
        ).values(tls_refresh_at=now))
        count += changed.rowcount
    return count
