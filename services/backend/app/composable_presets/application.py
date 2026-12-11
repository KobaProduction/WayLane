"""Application boundary for write-only reusable blocks and safe dependency impact."""

import json
from collections.abc import Callable
from uuid import uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from app.composable_presets import repository
from app.composable_presets.domain import (
    CompositionError,
    PresetReference,
    affected_blocks,
    compose_document,
    dependency_keys,
    inspect_document,
)
from app.db.base import begin_immediate_if_sqlite
from app.operation.tls_presets import decrypt_private_key, encrypt_private_key


class PresetConflict(CompositionError):
    """Saved preset revision changed or a dependency is still referenced."""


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


async def create_block(db: AsyncSession, *, name: str, kind: str, engine: str,
                       document: object) -> dict:
    block_id = str(uuid4())
    deps = await validate_block(db, engine, document, draft_id=block_id)
    cipher = encrypt_private_key(json.dumps(document, allow_nan=False, ensure_ascii=False))
    await repository.insert_block(db, block_id, name=name, kind=kind, engine=engine,
                                  ciphertext=cipher, dependencies=deps)
    row = await repository.read_block(db, block_id)
    return repository.public_block(row)


async def replace_block(db: AsyncSession, block_id: str, revision: int, *,
                        name: str, kind: str, engine: str, document: object) -> dict:
    await begin_immediate_if_sqlite(db)
    old = await repository.read_block(db, block_id, lock=True)
    if old is None:
        raise PresetConflict("Saved block does not exist")
    if old["revision"] != revision:
        raise PresetConflict("Saved block was updated; reload before replacing")
    if old["engine"] != engine or old["kind"] != kind:
        impact = await block_impact(db, kind="block", identifier=block_id)
        if impact["count"]:
            raise PresetConflict("Block kind or engine cannot change while it is referenced")
    deps = await validate_block(db, engine, document, draft_id=block_id)
    cipher = encrypt_private_key(json.dumps(document, allow_nan=False, ensure_ascii=False))
    updated = await repository.replace_block(db, block_id, revision,
                                             name=name, kind=kind, engine=engine,
                                             ciphertext=cipher, dependencies=deps)
    if not updated:
        raise PresetConflict("Saved block changed while replacing")
    row = await repository.read_block(db, block_id)
    return repository.public_block(row)


async def block_impact(db: AsyncSession, *, kind: str, identifier: str) -> dict:
    rows = await repository.list_blocks(db)
    affected = affected_blocks(rows, kind=kind, identifier=identifier)
    # Impact is a saved-document dependency set, not proof of Node delivery.
    return {"source_kind": kind, "source_id": identifier,
            "dependent_blocks": affected, "count": len(affected),
            "runtime_state": "not_queued", "requires_node_apply": True}


async def remove_block(db: AsyncSession, block_id: str, revision: int) -> None:
    await begin_immediate_if_sqlite(db)
    if await repository.read_block(db, block_id, lock=True) is None:
        raise PresetConflict("Saved block does not exist")
    affected = await block_impact(db, kind="block", identifier=block_id)
    if affected["count"]:
        raise PresetConflict("Block is used by other saved blocks")
    if not await repository.remove_block(db, block_id, revision):
        raise PresetConflict("Saved block was updated or deleted")


async def resolve_for_node(db: AsyncSession, document: object, engine: str) -> object:
    """Private integration port for future engine-specific node-facing compilers.

    Never return this result through an HTTP controller. Engine adapters must
    still validate their own schema and runtime admission before delivery.
    """
    fetch = await _build_sources(db, engine, document)
    return compose_document(document, fetch)
