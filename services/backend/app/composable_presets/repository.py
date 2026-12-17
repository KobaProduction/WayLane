"""SQL storage for encrypted composable preset bodies and public dependency metadata."""

from datetime import UTC, datetime

from sqlalchemy import delete, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.composable_presets import composable_preset_blocks
from app.db.tls import tls_presets


def public_block(row: dict) -> dict:
    return {key: row[key] for key in (
        "id", "name", "kind", "engine", "schema_version", "revision", "dependencies", "created_at", "updated_at"
    )}


async def list_blocks(db: AsyncSession) -> list[dict]:
    rows = (await db.execute(select(composable_preset_blocks).order_by(
        composable_preset_blocks.c.engine, composable_preset_blocks.c.name,
    ).limit(501))).mappings().all()
    if len(rows) > 500:
        raise ValueError("Too many reusable blocks; use a filtered registry")
    return [dict(row) for row in rows]


async def reference_metadata(db: AsyncSession) -> list[dict]:
    """Uncapped authority for dependency checks; never read sealed documents."""
    block = composable_preset_blocks.c
    result = await db.execute(select(block.id, block.name, block.engine, block.revision, block.dependencies))
    return [dict(row) for row in result.mappings()]


async def read_block(db: AsyncSession, block_id: str, *, lock: bool = False) -> dict | None:
    query = select(composable_preset_blocks).where(composable_preset_blocks.c.id == block_id)
    row = (await db.execute(query.with_for_update() if lock else query)).mappings().one_or_none()
    return dict(row) if row is not None else None


async def read_tls(db: AsyncSession, preset_id: str, *, lock: bool = False) -> dict | None:
    query = select(tls_presets).where(tls_presets.c.id == preset_id)
    row = (await db.execute(query.with_for_update() if lock else query)).mappings().one_or_none()
    return dict(row) if row is not None else None


async def insert_block(db: AsyncSession, block_id: str, *, name: str, engine: str, kind: str,
                       ciphertext: str, dependencies: list[dict]) -> None:
    now = datetime.now(UTC)
    await db.execute(insert(composable_preset_blocks).values(
        id=block_id, name=name, engine=engine, kind=kind, schema_version=1, revision=1,
        encrypted_document=ciphertext, dependencies=dependencies,
        created_at=now, updated_at=now,
    ))
    await db.commit()


async def replace_block(db: AsyncSession, block_id: str, expected_revision: int, *,
                        name: str, engine: str, kind: str, ciphertext: str,
                        dependencies: list[dict]) -> bool:
    result = await db.execute(update(composable_preset_blocks).where(
        composable_preset_blocks.c.id == block_id,
        composable_preset_blocks.c.revision == expected_revision,
    ).values(
        name=name, engine=engine, kind=kind, encrypted_document=ciphertext,
        dependencies=dependencies, revision=expected_revision + 1,
        updated_at=datetime.now(UTC),
    ))
    if result.rowcount != 1:
        await db.rollback()
        return False
    await db.commit()
    return True


async def remove_block(db: AsyncSession, block_id: str, expected_revision: int) -> bool:
    result = await db.execute(delete(composable_preset_blocks).where(
        composable_preset_blocks.c.id == block_id,
        composable_preset_blocks.c.revision == expected_revision,
    ))
    if result.rowcount != 1:
        await db.rollback()
        return False
    await db.commit()
    return True
