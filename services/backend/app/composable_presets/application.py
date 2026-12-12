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
from app.core_configs_catalog import repository as saved_cores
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


def tls_pair_document(preset_id: str) -> dict[str, str]:
    """Use the existing typed TLS dependency resolver, not copied secrets."""
    return {
        "cert": f"%preset:tls:{preset_id}:certificate%",
        "key": f"%preset:tls:{preset_id}:private_key%",
    }


async def ensure_tls_pair_block(db: AsyncSession, preset_id: str) -> dict:
    """Create or reuse one protected BlazeCore TLS pair block per resource.

    This is an explicit catalog action. It never binds or applies a Node, and
    the request/response transport only TLS identity and block metadata.
    """
    from uuid import UUID

    try:
        parsed = UUID(preset_id)
        if parsed.version != 4 or str(parsed) != preset_id:
            raise ValueError
    except (ValueError, AttributeError):
        raise PresetConflict("TLS resource must have a canonical UUIDv4") from None
    await begin_immediate_if_sqlite(db)
    resource = await repository.read_tls(db, preset_id, lock=True)
    if resource is None:
        raise PresetConflict("Referenced TLS certificate does not exist")
    document = tls_pair_document(preset_id)
    for row in await repository.list_blocks(db):
        if row["engine"] != "blazecore" or row["kind"] != "tls-pair":
            continue
        # A name collision is not proof of identity. Verify the encrypted
        # composition AST exactly before treating a block as reusable.
        if row["dependencies"] != [{"kind": "tls", "id": preset_id}]:
            continue
        try:
            existing = json.loads(decrypt_private_key(row["encrypted_document"]))
        except (ValueError, TypeError):
            continue
        if existing == document:
            return repository.public_block(row)
    display_name = " ".join(str(resource["name"]).split())[:65]
    name = f"TLS · {display_name} · {preset_id[:8]}"
    try:
        return await create_block(db, name=name, kind="tls-pair", engine="blazecore", document=document)
    except Exception:
        # Unique-name collision, including another kind, must never silently
        # select the wrong reusable block. The ordinary API reports it.
        await db.rollback()
        raise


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
    # Include Core documents bound directly or transitively through other blocks.
    # Do not expose Node identifiers without the separate nodes.read permission.
    affected_block_ids = {row["id"] for row in affected}
    if kind == "block":
        affected_block_ids.add(identifier)
    all_bindings = await saved_cores.cores_using_blocks(db, affected_block_ids)
    unique_cores = {row["id"]: {"id": row["id"], "name": row["name"],
                                 "revision": row["revision"]} for row in all_bindings}
    # Do not expose Node assignment counts to a caller with only cores.read;
    # the existing saved-Core /assignments API enforces nodes.read separately.
    # Impact is an advisory reference graph, not confirmation of runtime delivery.
    return {"source_kind": kind, "source_id": identifier,
            "dependent_blocks": affected, "dependent_cores": list(unique_cores.values()),
            "count": len(affected) + len(unique_cores),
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
