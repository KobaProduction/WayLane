"""SQLAlchemy adapter for encrypted standalone BlazeCore configuration documents."""

from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import delete, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.composable_presets import blazecore_preset_bindings, composable_preset_blocks
from app.db.models import (
    blazecore_saved_configs,
    node_agent_blazecore_desired,
    node_agent_blazecore_profiles,
    node_agent_registrations,
)


def metadata(row: dict) -> dict:
    return {key: row[key] for key in ("id", "name", "revision", "native_summary", "created_at", "updated_at")}


async def list_saved(db: AsyncSession) -> list[dict]:
    rows = (await db.execute(select(blazecore_saved_configs).order_by(
        blazecore_saved_configs.c.name, blazecore_saved_configs.c.id
    ).limit(201))).mappings().all()
    return [metadata(row) for row in rows]


async def saved_row(db: AsyncSession, config_id: str) -> dict | None:
    row = (await db.execute(select(blazecore_saved_configs).where(
        blazecore_saved_configs.c.id == config_id
    ))).mappings().one_or_none()
    return dict(row) if row is not None else None


async def node_snapshot(db: AsyncSession, node_uuid: str) -> dict | None:
    profile = node_agent_blazecore_profiles
    desired = node_agent_blazecore_desired
    node = node_agent_registrations
    row = (await db.execute(select(profile).join(
        desired, desired.c.node_uuid == profile.c.node_uuid
    ).join(node, node.c.node_uuid == profile.c.node_uuid).where(
        profile.c.node_uuid == node_uuid,
        node.c.status == "approved",
        desired.c.action == "deploy",
        desired.c.runtime_status == "running",
        desired.c.generation == desired.c.applied_generation,
        desired.c.generation == profile.c.generation,
    ))).mappings().one_or_none()
    return dict(row) if row is not None else None


async def save_snapshot(db: AsyncSession, name: str, profile: dict) -> dict:
    identifier = str(uuid4())
    now = datetime.now(UTC)
    summary = profile.get("native_summary") or {"listener_count": 0, "names": [], "ports": []}
    await db.execute(insert(blazecore_saved_configs).values(
        id=identifier, name=name, revision=1,
        encrypted_native_config=profile["encrypted_native_config"],
        encrypted_xhttp_publications=profile["encrypted_xhttp_publications"],
        native_summary=summary, created_at=now, updated_at=now,
    ))
    await db.commit()
    return {"id": identifier, "name": name, "revision": 1,
            "native_summary": summary, "created_at": now, "updated_at": now}


async def rename_saved(db: AsyncSession, config_id: str, revision: int, name: str) -> bool:
    result = await db.execute(update(blazecore_saved_configs).where(
        blazecore_saved_configs.c.id == config_id,
        blazecore_saved_configs.c.revision == revision,
    ).values(name=name, revision=revision + 1, updated_at=datetime.now(UTC)))
    if result.rowcount != 1:
        await db.rollback()
        return False
    await db.commit()
    return True


async def create_empty_saved(db: AsyncSession, name: str, ciphertext: str) -> dict:
    identifier = str(uuid4())
    now = datetime.now(UTC)
    summary = {"listener_count": 0, "names": [], "ports": []}
    await db.execute(insert(blazecore_saved_configs).values(
        id=identifier, name=name, revision=1,
        encrypted_native_config=ciphertext, encrypted_xhttp_publications=None,
        native_summary=summary, created_at=now, updated_at=now,
    ))
    await db.commit()
    return {"id": identifier, "name": name, "revision": 1,
            "native_summary": summary, "created_at": now, "updated_at": now}


async def replace_saved_entries(db: AsyncSession, config_id: str, revision: int,
                                ciphertext: str, summary: dict, *, name: str | None = None,
                                binding_changes: list[dict] | None = None) -> bool:
    values = {"encrypted_native_config": ciphertext, "native_summary": summary,
              "revision": revision + 1, "updated_at": datetime.now(UTC)}
    if name is not None:
        values["name"] = name
    result = await db.execute(update(blazecore_saved_configs).where(
        blazecore_saved_configs.c.id == config_id,
        blazecore_saved_configs.c.revision == revision,
    ).values(**values))
    if result.rowcount != 1:
        await db.rollback()
        return False
    for change in binding_changes or []:
        block_id = change["block_id"]
        if change["operation"] == "preset_binding_detach":
            removed = await db.execute(delete(blazecore_preset_bindings).where(
                blazecore_preset_bindings.c.config_id == config_id,
                blazecore_preset_bindings.c.block_id == block_id,
            ))
            if removed.rowcount != 1:
                await db.rollback()
                return False
        elif change["operation"] == "preset_binding_attach":
            await db.execute(insert(blazecore_preset_bindings).values(
                config_id=config_id, block_id=block_id,
                pinned_revision=change["pinned_revision"],
                insertion_mode=change["insertion_mode"],
                target_pointer=change["target_pointer"],
                target_identity=change["target_identity"],
                created_at=datetime.now(UTC),
            ))
        else:
            raise ValueError("Unsupported preset binding Draft operation")
    await db.commit()
    return True


async def copy_saved(db: AsyncSession, config_id: str, expected_revision: int,
                     name: str) -> dict | None:
    """Copy encrypted document bytes under a source-revision lock, without touching Node."""
    row = (await db.execute(select(blazecore_saved_configs).where(
        blazecore_saved_configs.c.id == config_id,
    ).with_for_update())).mappings().one_or_none()
    if row is None or row["revision"] != expected_revision:
        return None
    identifier = str(uuid4())
    now = datetime.now(UTC)
    await db.execute(insert(blazecore_saved_configs).values(
        id=identifier, name=name, revision=1,
        encrypted_native_config=row["encrypted_native_config"],
        encrypted_xhttp_publications=row["encrypted_xhttp_publications"],
        native_summary=row["native_summary"], created_at=now, updated_at=now,
    ))
    # Preserve references on copy, never resolve or copy secret block material.
    current_bindings = await list_preset_bindings(db, config_id)
    for binding in current_bindings:
        await db.execute(insert(blazecore_preset_bindings).values(
            config_id=identifier, block_id=binding["block_id"],
            pinned_revision=binding["pinned_revision"],
            insertion_mode=binding["insertion_mode"], target_pointer=binding["target_pointer"],
            target_identity=binding["target_identity"],
            created_at=now,
        ))
    await db.commit()
    return {"id": identifier, "name": name, "revision": 1,
            "native_summary": row["native_summary"], "created_at": now, "updated_at": now}


async def list_assignments(db: AsyncSession, config_id: str) -> list[dict]:
    profile = node_agent_blazecore_profiles
    registrations = node_agent_registrations
    rows = (await db.execute(select(
        profile.c.node_uuid, registrations.c.display_name,
        profile.c.source_config_revision, profile.c.revision.label("profile_revision"),
        profile.c.applied_revision, profile.c.status,
    ).join(registrations, registrations.c.node_uuid == profile.c.node_uuid).where(
        profile.c.source_config_id == config_id,
    ).order_by(registrations.c.display_name, profile.c.node_uuid))).mappings().all()
    return [dict(row) for row in rows]


async def delete_unassigned(db: AsyncSession, config_id: str, expected_revision: int) -> str:
    """Delete only a current, unused document; lock its FK target against assignment races."""
    row = (await db.execute(select(blazecore_saved_configs.c.revision).where(
        blazecore_saved_configs.c.id == config_id,
    ).with_for_update())).one_or_none()
    if row is None or row[0] != expected_revision:
        return "changed"
    used = (await db.execute(select(node_agent_blazecore_profiles.c.node_uuid).where(
        node_agent_blazecore_profiles.c.source_config_id == config_id,
    ).limit(1))).first()
    if used is not None:
        return "assigned"
    await db.execute(delete(blazecore_preset_bindings).where(
        blazecore_preset_bindings.c.config_id == config_id,
    ))
    await db.execute(delete(blazecore_saved_configs).where(
        blazecore_saved_configs.c.id == config_id,
        blazecore_saved_configs.c.revision == expected_revision,
    ))
    await db.commit()
    return "deleted"


async def list_preset_bindings(db: AsyncSession, config_id: str) -> list[dict]:
    bindings = blazecore_preset_bindings
    blocks = composable_preset_blocks
    rows = (await db.execute(select(
        bindings.c.block_id, bindings.c.pinned_revision, bindings.c.created_at,
        bindings.c.insertion_mode, bindings.c.target_pointer, bindings.c.target_identity,
        blocks.c.name.label("block_name"), blocks.c.kind.label("block_kind"),
        blocks.c.engine.label("block_engine"), blocks.c.revision.label("block_revision"),
    ).join(blocks, blocks.c.id == bindings.c.block_id).where(
        bindings.c.config_id == config_id,
    ).order_by(bindings.c.created_at, bindings.c.block_id))).mappings().all()
    return [dict(row) for row in rows]


async def insert_preset_binding(db: AsyncSession, *, config_id: str,
                                expected_revision: int, block_id: str,
                                pinned_revision: int | None, insertion_mode: str = "append",
                                target_pointer: str | None = None,
                                target_identity: str | None = None) -> bool:
    result = await db.execute(update(blazecore_saved_configs).where(
        blazecore_saved_configs.c.id == config_id,
        blazecore_saved_configs.c.revision == expected_revision,
    ).values(revision=expected_revision + 1, updated_at=datetime.now(UTC)))
    if result.rowcount != 1:
        await db.rollback()
        return False
    await db.execute(insert(blazecore_preset_bindings).values(
        config_id=config_id, block_id=block_id, pinned_revision=pinned_revision,
        insertion_mode=insertion_mode, target_pointer=target_pointer,
        target_identity=target_identity, created_at=datetime.now(UTC),
    ))
    await db.commit()
    return True


async def remove_preset_binding(db: AsyncSession, *, config_id: str,
                                expected_revision: int, block_id: str) -> bool:
    row = (await db.execute(select(blazecore_preset_bindings.c.block_id).where(
        blazecore_preset_bindings.c.config_id == config_id,
        blazecore_preset_bindings.c.block_id == block_id,
    ))).first()
    if row is None:
        return False
    result = await db.execute(update(blazecore_saved_configs).where(
        blazecore_saved_configs.c.id == config_id,
        blazecore_saved_configs.c.revision == expected_revision,
    ).values(revision=expected_revision + 1, updated_at=datetime.now(UTC)))
    if result.rowcount != 1:
        await db.rollback()
        return False
    await db.execute(delete(blazecore_preset_bindings).where(
        blazecore_preset_bindings.c.config_id == config_id,
        blazecore_preset_bindings.c.block_id == block_id,
    ))
    await db.commit()
    return True


async def cores_using_blocks(db: AsyncSession, block_ids: set[str]) -> list[dict]:
    if not block_ids:
        return []
    bind = blazecore_preset_bindings
    cores = blazecore_saved_configs
    rows = (await db.execute(select(
        cores.c.id, cores.c.name, cores.c.revision,
        bind.c.block_id, bind.c.pinned_revision,
    ).join(bind, bind.c.config_id == cores.c.id).where(
        bind.c.block_id.in_(block_ids),
    ).order_by(cores.c.name, bind.c.block_id))).mappings().all()
    return [dict(row) for row in rows]
