"""Orchestrate the reusable protected block catalog through inward-only ports."""

from collections.abc import Awaitable, Callable
from uuid import UUID

from .domain import (
    BlockDraft,
    CompositionError,
    PresetConflict,
    PresetReference,
    affected_blocks,
    inspect_document,
    require_preset_material,
    tls_pair_document,
)
from .ports import PresetCatalog, PresetMaterials


class PresetAdmin:
    def __init__(self, store: PresetCatalog, new_id: Callable[[], str]):
        self.store = store
        self.new_id = new_id

    async def create(self, draft: BlockDraft) -> dict:
        block_id = self.new_id()
        dependencies = await self.store.validate(block_id, draft)
        await self.store.insert(block_id, draft, dependencies)
        return await self.store.after_write(block_id)

    async def replace(self, block_id: str, revision: int, draft: BlockDraft) -> dict:
        await self.store.lock()
        old = await self.store.get(block_id, lock=True)
        if old is None:
            raise PresetConflict("Saved block does not exist")
        if old.metadata["revision"] != revision:
            raise PresetConflict("Saved block was updated; reload before replacing")
        if old.metadata["engine"] != draft.engine or old.metadata["kind"] != draft.kind:
            impact = await self.impact(kind="block", identifier=block_id)
            if impact["count"]:
                raise PresetConflict("Block kind or engine cannot change while it is referenced")
        dependencies = await self.store.validate(block_id, draft)
        if not await self.store.replace(block_id, revision, draft, dependencies):
            raise PresetConflict("Saved block changed while replacing")
        return await self.store.after_write(block_id)

    async def impact(self, *, kind: str, identifier: str) -> dict:
        rows = [record.metadata for record in await self.store.list()]
        affected = affected_blocks(rows, kind=kind, identifier=identifier)
        block_ids = {row["id"] for row in affected}
        if kind == "block":
            block_ids.add(identifier)
        unique_cores = {row["id"]: _public_core_reference(row) for row in await self.store.bound_cores(block_ids)}
        # This is an advisory reference graph, not confirmation of runtime delivery.
        return {"source_kind": kind, "source_id": identifier,
                "dependent_blocks": affected, "dependent_cores": list(unique_cores.values()),
                "count": len(affected) + len(unique_cores),
                "runtime_state": "not_queued", "requires_node_apply": True}

    async def remove(self, block_id: str, revision: int) -> None:
        await self.store.lock()
        if await self.store.get(block_id, lock=True) is None:
            raise PresetConflict("Saved block does not exist")
        if (await self.impact(kind="block", identifier=block_id))["count"]:
            raise PresetConflict("Block is used by other saved blocks")
        if not await self.store.remove(block_id, revision):
            raise PresetConflict("Saved block was updated or deleted")

    async def ensure_tls_pair(self, preset_id: str) -> dict:
        _require_tls_id(preset_id)
        await self.store.lock()
        resource = await self.store.tls_name(preset_id)
        if resource is None:
            raise PresetConflict("Referenced TLS certificate does not exist")
        document = tls_pair_document(preset_id)
        if (existing := await self._find_tls_pair(preset_id, document)) is not None:
            return existing
        display_name = " ".join(str(resource).split())[:65]
        name = f"TLS · {display_name} · {preset_id[:8]}"
        try:
            return await self.create(BlockDraft(name, "blazecore", "tls-pair", document))
        except Exception:
            # A unique-name collision is never proof of a reusable block's identity.
            await self.store.rollback()
            raise

    async def _find_tls_pair(self, preset_id: str, document: dict[str, str]) -> dict | None:
        for record in await self.store.list():
            row = record.metadata
            if (row["engine"] == "blazecore" and row["kind"] == "tls-pair"
                    and row["dependencies"] == [{"kind": "tls", "id": preset_id}]
                    and self.store.matches_template(record, document)):
                return row
        return None


def _public_core_reference(row: dict) -> dict:
    fields = ("id", "name", "revision", "engine")
    return {key: row[key] for key in fields if key in row}


def _require_tls_id(preset_id: str) -> None:
    try:
        parsed = UUID(preset_id)
        if parsed.version != 4 or str(parsed) != preset_id:
            raise ValueError
    except (ValueError, AttributeError):
        raise PresetConflict("TLS resource must have a canonical UUIDv4") from None


async def preload_sources(
    storage: PresetMaterials, engine: str, template: object, *, draft_id: str | None = None
) -> Callable[[PresetReference], tuple[object, int]]:
    """Read only the reachable graph within the adapter's selected transaction scope."""
    fetched: dict[tuple[str, str], tuple[object, int]] = {}
    pending = list(inspect_document(template))
    while pending:
        reference = pending.pop()
        key = reference.resource()
        if key in fetched:
            continue
        if len(fetched) >= 128:
            raise CompositionError("Preset dependency graph exceeds limit")
        material, revision = await _read_source(storage, engine, reference, draft_id)
        if reference.kind == "block":
            pending.extend(inspect_document(material))
        fetched[key] = (material, revision)
    return _resolved_fetcher(fetched)


def _resolved_fetcher(
    fetched: dict[tuple[str, str], tuple[object, int]],
) -> Callable[[PresetReference], tuple[object, int]]:
    def fetch(reference: PresetReference) -> tuple[object, int]:
        if reference.resource() not in fetched:
            raise CompositionError("Preset dependency was not resolved")
        return fetched[reference.resource()]

    return fetch


async def _read_source(
    storage: PresetMaterials, engine: str, reference: PresetReference, draft_id: str | None
) -> tuple[object, int]:
    if reference.kind == "block":
        if draft_id == reference.identifier:
            raise CompositionError("Preset cannot reference itself")
        stored = await storage.read_block(reference.identifier)
        block = require_preset_material(reference, stored, engine)
        return storage.decode_block(block), block.revision
    stored = await storage.read_tls(reference.identifier)
    tls = require_preset_material(reference, stored, engine)
    return tls.value, tls.revision


_CATALOG_LIMIT = 500


async def bounded_catalog_rows[Row](load: Callable[[int], Awaitable[list[Row]]]) -> list[Row]:
    rows = await load(_CATALOG_LIMIT + 1)
    if len(rows) > _CATALOG_LIMIT:
        raise ValueError("Too many reusable blocks; use a filtered registry")
    return rows
