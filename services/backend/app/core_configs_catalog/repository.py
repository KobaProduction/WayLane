"""SQLAlchemy adapter for encrypted standalone BlazeCore configuration documents."""

from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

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
                                ciphertext: str, summary: dict) -> bool:
    result = await db.execute(update(blazecore_saved_configs).where(
        blazecore_saved_configs.c.id == config_id,
        blazecore_saved_configs.c.revision == revision,
    ).values(encrypted_native_config=ciphertext, native_summary=summary,
             revision=revision + 1, updated_at=datetime.now(UTC)))
    if result.rowcount != 1:
        await db.rollback()
        return False
    await db.commit()
    return True
