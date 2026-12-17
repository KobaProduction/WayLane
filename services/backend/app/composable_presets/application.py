"""Orchestrate the reusable protected block catalog through inward-only ports."""

from collections.abc import Callable
from uuid import UUID

from .domain import BlockDraft, PresetConflict, affected_blocks, tls_pair_document
from .ports import PresetCatalog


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
        unique_cores = {row["id"]: {"id": row["id"], "name": row["name"], "revision": row["revision"]}
                        for row in await self.store.bound_cores(block_ids)}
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
        try:
            parsed = UUID(preset_id)
            if parsed.version != 4 or str(parsed) != preset_id:
                raise ValueError
        except (ValueError, AttributeError):
            raise PresetConflict("TLS resource must have a canonical UUIDv4") from None
        await self.store.lock()
        resource = await self.store.tls_name(preset_id)
        if resource is None:
            raise PresetConflict("Referenced TLS certificate does not exist")
        document = tls_pair_document(preset_id)
        for record in await self.store.list():
            row = record.metadata
            if (row["engine"] == "blazecore" and row["kind"] == "tls-pair"
                    and row["dependencies"] == [{"kind": "tls", "id": preset_id}]
                    and self.store.matches_template(record, document)):
                return row
        display_name = " ".join(str(resource).split())[:65]
        name = f"TLS · {display_name} · {preset_id[:8]}"
        try:
            return await self.create(BlockDraft(name, "blazecore", "tls-pair", document))
        except Exception:
            # A unique-name collision is never proof of a reusable block's identity.
            await self.store.rollback()
            raise
