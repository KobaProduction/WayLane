"""Compose the protected preset policy with SQL and the existing secret store."""

import json
from collections.abc import Callable
from functools import partial
from uuid import uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from app.composable_presets.application import PresetAdmin, bounded_catalog_rows, preload_sources
from app.composable_presets.domain import (
    BlockDraft,
    CompositionError,
    PresetConflict,
    PresetMaterial,
    PresetReference,
    StoredBlock,
    affected_blocks,
    compose_document,
    dependency_keys,
)
from app.composable_presets.domain.semantics import PortablePresetError, parse_portable
from app.core_configs_catalog.adapters import repository as saved_cores
from app.db.base import begin_immediate_if_sqlite
from app.tls_material.adapters.vault import decrypt_private_key, encrypt_private_key

from . import repository


class SqlPresetMaterials:
    def __init__(self, db: AsyncSession, *, lock: bool) -> None:
        self.db = db
        self.lock = lock

    async def read_block(self, identifier: str) -> PresetMaterial | None:
        row = await repository.read_block(self.db, identifier, lock=self.lock)
        if row is None:
            return None
        return PresetMaterial(row["encrypted_document"], int(row["revision"]), row["engine"])

    async def read_tls(self, identifier: str) -> PresetMaterial | None:
        row = await repository.read_tls(self.db, identifier, lock=self.lock)
        if row is None:
            return None
        value = {"certificate": row["certificate_pem"], "private_key": decrypt_private_key(row["encrypted_private_key"])}
        return PresetMaterial(value, int(row["revision"]))

    def decode_block(self, material: PresetMaterial) -> object:
        try:
            return json.loads(decrypt_private_key(material.value))
        except (ValueError, json.JSONDecodeError) as exc:
            raise CompositionError("Protected block document is unavailable") from exc


async def _build_sources(
    db: AsyncSession, engine: str, template: object, *,
    draft_id: str | None = None,
    lock: bool = False,
) -> Callable[[PresetReference], tuple[object, int]]:
    return await preload_sources(SqlPresetMaterials(db, lock=lock), engine, template, draft_id=draft_id)


async def validate_block(db: AsyncSession, engine: str, document: object, *,
                         draft_id: str | None = None, kind: str = "") -> list[dict[str, str]]:
    """Validate recursively, including pinned TLS revisions, without exposing expanded secrets."""
    await begin_immediate_if_sqlite(db)
    deps = dependency_keys(document)
    fetch = await _build_sources(db, engine, document, draft_id=draft_id, lock=True)
    expanded = compose_document(document, fetch)
    if kind.startswith("shared."):
        _validate_portable(kind, engine, expanded)
    return deps


def _validate_portable(kind: str, engine: str, expanded: object) -> None:
    if engine != "any":
        raise CompositionError("Portable block kinds require engine any")
    try:
        parse_portable(kind, expanded)
    except PortablePresetError as exc:
        raise CompositionError(str(exc)) from exc


async def resolve_for_node(db: AsyncSession, document: object, engine: str, *, lock: bool = False) -> object:
    """Private graph expansion; engine adapters still own target and runtime admission."""
    fetch = await _build_sources(db, engine, document, lock=lock)
    return compose_document(document, fetch)


def _record(row: dict) -> StoredBlock:
    return StoredBlock(repository.public_block(row), row["encrypted_document"])


def _values(draft: BlockDraft, dependencies: list[dict[str, str]]) -> dict:
    cipher = encrypt_private_key(json.dumps(draft.document, allow_nan=False, ensure_ascii=False))
    return {"name": draft.name, "kind": draft.kind, "engine": draft.engine,
            "ciphertext": cipher, "dependencies": dependencies}


class SQLPresetCatalog:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def lock(self) -> None:
        await begin_immediate_if_sqlite(self.db)

    async def rollback(self) -> None:
        await self.db.rollback()

    async def get(self, identifier: str, *, lock: bool = False) -> StoredBlock | None:
        row = await repository.read_block(self.db, identifier, lock=lock)
        return _record(row) if row is not None else None

    async def list(self) -> list[StoredBlock]:
        rows = await list_protected_blocks(self.db)
        return [_record(row) for row in rows]

    async def bound_cores(self, identifiers: set[str]) -> list[dict]:
        blaze = await saved_cores.cores_using_blocks(self.db, identifiers)
        return [*blaze, *await repository.xray_cores_using_blocks(self.db, identifiers)]

    async def tls_name(self, identifier: str) -> str | None:
        row = await repository.read_tls(self.db, identifier, lock=True)
        return None if row is None else row["name"]

    def matches_template(self, record: StoredBlock, document: object) -> bool:
        try:
            existing = json.loads(decrypt_private_key(record.sealed))
        except (ValueError, TypeError):
            return False
        return existing == document

    async def validate(self, identifier: str, draft: BlockDraft) -> list[dict[str, str]]:
        return await validate_block(self.db, draft.engine, draft.document, draft_id=identifier, kind=draft.kind)

    async def insert(self, identifier: str, draft: BlockDraft, dependencies: list[dict[str, str]]) -> None:
        await repository.insert_block(self.db, identifier, **_values(draft, dependencies))

    async def replace(self, identifier: str, revision: int, draft: BlockDraft, dependencies: list[dict[str, str]]) -> bool:
        affected = affected_blocks(await repository.reference_metadata(self.db), kind="block", identifier=identifier)
        if await repository.xray_cores_using_blocks(self.db, {identifier, *(row["id"] for row in affected)}):
            raise PresetConflict("A saved Xray Core pins this material; bind a different preset before replacing it")
        return await repository.replace_block(self.db, identifier, revision, **_values(draft, dependencies))

    async def after_write(self, identifier: str) -> dict:
        return repository.public_block(await repository.read_block(self.db, identifier))

    async def remove(self, identifier: str, revision: int) -> bool:
        return await repository.remove_block(self.db, identifier, revision)


def _admin(db: AsyncSession) -> PresetAdmin:
    return PresetAdmin(SQLPresetCatalog(db), new_id=lambda: str(uuid4()))


async def create_block(db: AsyncSession, *, name: str, kind: str, engine: str, document: object) -> dict:
    return await _admin(db).create(BlockDraft(name, engine, kind, document))


async def replace_block(db: AsyncSession, block_id: str, revision: int, *,
                        name: str, kind: str, engine: str, document: object) -> dict:
    return await _admin(db).replace(block_id, revision, BlockDraft(name, engine, kind, document))


async def remove_block(db: AsyncSession, block_id: str, revision: int) -> None:
    await _admin(db).remove(block_id, revision)


async def block_impact(db: AsyncSession, *, kind: str, identifier: str) -> dict:
    return await _admin(db).impact(kind=kind, identifier=identifier)


async def tls_dependency_count(db: AsyncSession, preset_id: str) -> int:
    affected = affected_blocks(await repository.reference_metadata(db), kind="tls", identifier=preset_id)
    block_ids = sorted(row["id"] for row in affected)
    bound_cores: set[str] = set()
    # Bound SQL parameters independently from the public 500-item registry limit.
    for offset in range(0, len(block_ids), 400):
        rows = await saved_cores.cores_using_blocks(db, set(block_ids[offset:offset + 400]))
        bound_cores.update(row["id"] for row in rows)
    return len(affected) + len(bound_cores)


async def ensure_tls_pair_block(db: AsyncSession, preset_id: str) -> dict:
    return await _admin(db).ensure_tls_pair(preset_id)


async def list_protected_blocks(db: AsyncSession) -> list[dict]:
    """Private compiler view; may carry ciphertext needed for native value-shape classification."""
    return await bounded_catalog_rows(partial(repository.list_blocks, db))


async def list_public_blocks(db: AsyncSession) -> list[dict]:
    return await bounded_catalog_rows(partial(repository.list_public_blocks, db))


async def read_public_block(db: AsyncSession, block_id: str) -> dict | None:
    return await repository.read_public_block(db, block_id)


async def tls_resource_exists(db: AsyncSession, preset_id: str) -> bool:
    return await repository.tls_exists(db, preset_id)
