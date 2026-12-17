"""Compose the protected preset policy with SQL and the existing secret store."""

import json
from collections.abc import Callable
from uuid import uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from app.composable_presets import repository
from app.composable_presets.application import PresetAdmin
from app.composable_presets.domain import (
    BlockDraft,
    CompositionError,
    PresetReference,
    StoredBlock,
    affected_blocks,
    compose_document,
    dependency_keys,
    inspect_document,
)
from app.core_configs_catalog import repository as saved_cores
from app.db.base import begin_immediate_if_sqlite
from app.operation.tls_presets import decrypt_private_key, encrypt_private_key


async def _build_sources(
    db: AsyncSession, engine: str, template: object, *,
    draft_id: str | None = None,
    lock: bool = False,
) -> Callable[[PresetReference], tuple[object, int]]:
    """Preload only reachable references in the trusted Backend, not into API JSON."""
    fetched: dict[tuple[str, str], tuple[object, int]] = {}
    pending = list(inspect_document(template))
    visited = 0
    while pending:
        reference = pending.pop()
        key = reference.resource()
        if key in fetched:
            continue
        visited += 1
        if visited > 128:
            raise CompositionError("Preset dependency graph exceeds limit")
        if reference.kind == "block":
            if draft_id == reference.identifier:
                raise CompositionError("Preset cannot reference itself")
            stored = await repository.read_block(db, reference.identifier, lock=lock)
            if stored is None:
                raise CompositionError("Referenced block does not exist")
            if stored["engine"] not in {"any", engine}:
                raise CompositionError("Referenced block does not support this engine")
            try:
                material = json.loads(decrypt_private_key(stored["encrypted_document"]))
            except (ValueError, json.JSONDecodeError) as exc:
                raise CompositionError("Protected block document is unavailable") from exc
            version = int(stored["revision"])
            pending.extend(inspect_document(material))
        else:
            stored = await repository.read_tls(db, reference.identifier, lock=lock)
            if stored is None:
                raise CompositionError("Referenced TLS certificate does not exist")
            material = {"certificate": stored["certificate_pem"],
                        "private_key": decrypt_private_key(stored["encrypted_private_key"])}
            version = int(stored["revision"])
        fetched[key] = (material, version)

    def fetch(reference: PresetReference) -> tuple[object, int]:
        if reference.resource() not in fetched:
            raise CompositionError("Preset dependency was not resolved")
        return fetched[reference.resource()]

    return fetch


async def validate_block(db: AsyncSession, engine: str, document: object, *,
                         draft_id: str | None = None) -> list[dict[str, str]]:
    """Validate recursively, including pinned TLS revisions, without exposing expanded secrets."""
    await begin_immediate_if_sqlite(db)
    deps = dependency_keys(document)
    fetch = await _build_sources(db, engine, document, draft_id=draft_id, lock=True)
    compose_document(document, fetch)
    return deps


async def resolve_for_node(db: AsyncSession, document: object, engine: str) -> object:
    """Private integration port for future engine-specific node-facing compilers.

    Never return this result through an HTTP controller. Engine adapters must
    still validate their own schema and runtime admission before delivery.
    """
    fetch = await _build_sources(db, engine, document)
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
        return [_record(row) for row in await repository.list_blocks(self.db)]

    async def bound_cores(self, identifiers: set[str]) -> list[dict]:
        return await saved_cores.cores_using_blocks(self.db, identifiers)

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
        return await validate_block(self.db, draft.engine, draft.document, draft_id=identifier)

    async def insert(self, identifier: str, draft: BlockDraft, dependencies: list[dict[str, str]]) -> None:
        await repository.insert_block(self.db, identifier, **_values(draft, dependencies))

    async def replace(self, identifier: str, revision: int, draft: BlockDraft, dependencies: list[dict[str, str]]) -> bool:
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
