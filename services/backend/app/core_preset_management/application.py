from contextlib import asynccontextmanager

from app.core_preset_management.domain import (
    BindingRequest,
    CreatedPreset,
    ManualBinding,
    PresetBindingConflict,
    PresetBindingNotFound,
    PresetCoreNotFound,
    PresetHasReferences,
    PresetInUseByNode,
    PresetNameConflict,
    PresetNotFound,
    PresetRevisionConflict,
    PresetTargetInvalid,
    PublicBinding,
    RenamedPreset,
    ReplacedPreset,
    normalize_preset_name,
    supports_managed_presets,
    validate_binding_tag,
)
from app.core_preset_management.ports import CorePresetBindingStore, CorePresetCatalogStore, PresetAssignmentReader


async def ensure_preset_change_is_unassigned(assignments: PresetAssignmentReader, core_ids: list[int]) -> None:
    if core_ids and await assignments.has_persisted_assignment(core_ids):
        raise PresetInUseByNode(
            "Core is assigned to an autonomous Node; apply a different Core profile before changing its managed presets"
        )


@asynccontextmanager
async def _publish_binding(store: CorePresetBindingStore):
    try:
        yield
        await store.stage_core_projection()
        await store.commit_binding()
    except (PresetBindingConflict, PresetRevisionConflict):
        await store.rollback()
        raise


class CorePresetBindings:
    def __init__(self, store: CorePresetBindingStore) -> None:
        self.store = store

    async def bind(self, request: BindingRequest) -> PublicBinding:
        await self.store.begin()
        core, kind = await self._prepare(request)
        binding_id = await self._write_binding(kind, request)
        await self.store.refresh_core()
        return PublicBinding(binding_id, core.id, request.preset_id, request.inbound_tag, kind)

    async def preview(self, request: BindingRequest) -> dict:
        await self.store.begin()
        try:
            core, kind = await self._prepare(request)
            return {"core_id": core.id, "preset_id": request.preset_id, "inbound_tag": request.inbound_tag,
                    "kind": kind, "runtime_state": "not_queued", "requires_node_apply": True}
        finally:
            await self.store.rollback()

    async def _prepare(self, request: BindingRequest):
        kind = await self.store.lock_preset_kind(request.preset_id)
        if kind is None:
            raise PresetNotFound("Core preset not found")
        core = await self.store.lock_core_target(request.core_id)
        await ensure_preset_change_is_unassigned(self.store, [request.core_id])
        validate_binding_tag(kind, request.inbound_tag)
        if core is None:
            raise PresetCoreNotFound("Core not found")
        if not supports_managed_presets(core):
            raise PresetTargetInvalid("Managed presets only support Xray cores")
        self.store.prepare_binding(kind, request)
        return core, kind

    async def _write_binding(self, kind: str, request: BindingRequest) -> str:
        existing = await self.store.lookup_binding(request.core_id, kind, request.inbound_tag)
        async with _publish_binding(self.store):
            if existing is None:
                binding_id = await self.store.insert_binding(kind, request)
            else:
                binding_id = existing.id
                await self.store.change_binding(binding_id, request.preset_id)
        return binding_id

    async def make_reality_manual(self, core_id: int, inbound_tag: str) -> ManualBinding:
        await self.store.begin()
        core = await self.store.lock_core_target(core_id)
        await ensure_preset_change_is_unassigned(self.store, [core_id])
        binding = await self.store.lookup_binding(core_id, "reality", inbound_tag)
        if binding is None:
            raise PresetBindingNotFound("REALITY preset binding not found")
        if core is None or not supports_managed_presets(core):
            raise PresetTargetInvalid("REALITY binding requires an Xray core")
        self.store.prepare_manual_reality(inbound_tag, binding)
        async with _publish_binding(self.store):
            await self.store.remove_binding(binding.id)
        await self.store.refresh_core()
        return ManualBinding(core.id, inbound_tag)


class CorePresetCatalog:
    def __init__(self, store: CorePresetCatalogStore) -> None:
        self.store = store

    async def create(self, name: str, kind: str) -> CreatedPreset:
        public_data = self.store.compile_material(kind)
        name = normalize_preset_name(name)
        try:
            preset_id = await self.store.add(name, kind)
            await self.store.commit_unique()
        except PresetNameConflict:
            await self.store.rollback()
            raise
        return CreatedPreset(preset_id, name, kind, public_data)

    async def rename(self, preset_id: str, name: str, expected_revision: int) -> RenamedPreset:
        name = normalize_preset_name(name)
        try:
            if not await self.store.rename(preset_id, name, expected_revision):
                await self.store.rollback()
                if not await self.store.exists(preset_id):
                    raise PresetNotFound("Core preset not found")
                raise PresetRevisionConflict("Core preset changed; reload before renaming")
            await self.store.commit_unique()
        except PresetNameConflict:
            await self.store.rollback()
            raise
        return RenamedPreset(preset_id, name, expected_revision + 1)

    async def replace(self, preset_id: str, name: str, kind: str, expected_revision: int | None) -> ReplacedPreset:
        await self.store.begin()
        current = await self.store.lock_revision(preset_id)
        if current is None:
            raise PresetNotFound("Core preset not found")
        if expected_revision is not None and current.revision != expected_revision:
            raise PresetRevisionConflict("Core preset changed; reload before replacing")
        if current.kind != kind:
            raise PresetTargetInvalid("Preset kind cannot change")
        name = normalize_preset_name(name)
        public_data = self.store.compile_material(kind)
        affected = await self._prepare_references(preset_id, kind)
        try:
            await self.store.replace(preset_id, name)
            await self.store.stage_replacement_projections()
            await self.store.commit_unique()
        except (PresetBindingConflict, PresetNameConflict, PresetRevisionConflict):
            await self.store.rollback()
            raise
        await self.store.refresh_replaced_cores()
        return ReplacedPreset(preset_id, name, kind, public_data, affected, bool(affected))

    async def _prepare_references(self, preset_id: str, kind: str) -> list[int]:
        initial = await self.store.references(preset_id)
        ordered = sorted({reference.core_id for reference in initial})
        locked = {core_id: await self.store.lock_core_target(core_id) for core_id in ordered}
        # A manual detach or rebind may have finished while waiting for a Core lock.
        references = await self.store.references(preset_id, lock=True)
        affected = sorted({reference.core_id for reference in references})
        if any(core_id not in locked for core_id in affected):
            raise PresetBindingConflict("Core preset bindings changed; reload before replacing")
        await ensure_preset_change_is_unassigned(self.store, affected)
        for reference in references:
            core = locked[reference.core_id]
            if core is None:
                raise PresetCoreNotFound("Core not found")
            if not supports_managed_presets(core):
                raise PresetTargetInvalid("Managed presets only support Xray cores")
            self.store.prepare_replacement(preset_id, kind, reference)
        return affected

    async def delete(self, preset_id: str) -> None:
        await self.store.begin()
        if await self.store.lock_revision(preset_id) is None:
            raise PresetNotFound("Core preset not found")
        if await self.store.has_reference(preset_id):
            raise PresetHasReferences("Preset is attached to a core; replace or remove its managed references first")
        try:
            await self.store.remove(preset_id)
            await self.store.commit()
        except PresetHasReferences:
            await self.store.rollback()
            raise
