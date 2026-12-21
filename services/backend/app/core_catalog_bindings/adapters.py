"""Connect the preset-binding use cases to existing encrypted compilation and SQL."""

import json
from collections.abc import Set as AbstractSet
from functools import partial

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.composable_presets.adapters import list_protected_blocks
from app.composable_presets.domain import CompositionError, parse_reference
from app.composable_presets.domain.semantics import PORTABLE_SLOTS
from app.core_configs_catalog.adapters import preset_bindings as compilation, repository
from app.core_configs_catalog.adapters.preset_overlays import check_overlay, named_pointer, target_identity
from app.core_configs_catalog.domain.preset_composition import NATIVE_BLOCK_KINDS, public_native_block_names
from app.core_configs_catalog.domain.preset_targets import public_native_preset_targets
from app.db.base import begin_immediate_if_sqlite
from app.tls_material.adapters.vault import decrypt_private_key

from . import application
from .domain import (
    AttachedBinding,
    AttachRequest,
    BindingConflict,
    BindingListing,
    BindingWorkspace,
    CandidateListing,
    ExpandedBlock,
    Placement,
    PresetTarget,
    PresetTargetSlot,
    SavedDocument,
)
from .ports import NativeEntries


class SqlPresetBindings:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    def assert_target(self, mode: str, pointer: str | None) -> None:
        check_overlay(mode, pointer)

    async def load_document(self, config_id: str) -> SavedDocument[dict] | None:
        row = await repository.saved_row(self.db, config_id)
        return SavedDocument(row["revision"], row) if row is not None else None

    def source(self, saved: SavedDocument[dict]) -> NativeEntries:
        return compilation._saved_document_entries(saved.recorded)

    def canonical_pointer(self, entries: NativeEntries, pointer: str) -> str:
        return named_pointer(entries, pointer)

    def target_identity(self, entries: NativeEntries, pointer: str) -> str:
        return target_identity(entries, pointer)

    async def attached(self, config_id: str) -> list[AttachedBinding[dict]]:
        rows = await repository.list_preset_bindings(self.db, config_id)
        return [_binding(row) for row in rows]

    async def expand(
        self, request: AttachRequest, placement: Placement, entries: NativeEntries,
    ) -> ExpandedBlock[object]:
        kind, material, row = await compilation._expand(
            self.db, request.block_id, request.block_revision, append=placement.mode == "append",
            source=entries, pointer=placement.pointer,
        )
        if kind not in PORTABLE_SLOTS and _portable_only(entries, placement.pointer):
            raise BindingConflict("This target only accepts a supported reusable semantic block")
        return ExpandedBlock(kind, row["name"], row["engine"], row["revision"], material)

    async def validate(
        self, saved: SavedDocument[dict], attached: list[AttachedBinding[dict]],
        expanded: ExpandedBlock[object], placement: Placement,
    ) -> None:
        await compilation.compose_entries(
            self.db, saved.recorded, [binding.private for binding in attached], document_v1=True,
            extra=(expanded.kind, expanded.material, placement.mode, placement.pointer, placement.identity),
        )

    def public_append_names(self, expanded: ExpandedBlock[object]) -> list[dict[str, str]]:
        return public_native_block_names(expanded.kind, expanded.material)

    async def lock_for_write(self) -> None:
        await begin_immediate_if_sqlite(self.db)

    async def bind(self, request: AttachRequest, placement: Placement, pinned: int | None) -> bool:
        try:
            return await repository.insert_preset_binding(
                self.db, config_id=request.config_id, expected_revision=request.config_revision,
                block_id=request.block_id, pinned_revision=pinned, insertion_mode=placement.mode,
                target_pointer=placement.pointer, target_identity=placement.identity,
            )
        except IntegrityError:
            await self.db.rollback()
            raise BindingConflict("Preset was already attached or Core was removed") from None

    async def unbind(self, config_id: str, revision: int, block_id: str) -> bool:
        return await repository.remove_preset_binding(
            self.db, config_id=config_id, expected_revision=revision, block_id=block_id,
        )


    def binding_listing(self, binding: AttachedBinding[dict]) -> BindingListing:
        row = binding.private
        return BindingListing(
            binding.block_id, row["block_name"], row["block_kind"], row["block_engine"],
            row["pinned_revision"], row["block_revision"], row["insertion_mode"], binding.pointer,
        )

    async def candidates(self) -> list[CandidateListing]:
        return [_choice(row) for row in await list_protected_blocks(self.db)]

    def public_targets(self, entries: NativeEntries) -> list[PresetTarget]:
        return [_target_summary(target) for target in public_native_preset_targets(entries)]

    def native_append_kinds(self) -> AbstractSet[str]:
        return NATIVE_BLOCK_KINDS

    async def draft_attached(self, config_id: str, saved: SavedDocument[dict]) -> list[AttachedBinding[dict]]:
        if "renamed_bindings" in saved.recorded:
            return [_binding(row) for row in saved.recorded["renamed_bindings"]]
        return await self.attached(config_id)

    def planned_attachment(
        self, block_id: str, block: ExpandedBlock[object], placement: Placement, pin: int | None,
    ) -> AttachedBinding[dict]:
        return _binding({
            "block_id": block_id, "pinned_revision": pin,
            "insertion_mode": placement.mode, "target_pointer": placement.pointer, "target_identity": placement.identity,
            "block_name": block.name, "block_kind": block.kind, "block_engine": block.engine,
            "block_revision": block.revision,
        })

    async def validate_draft(
        self, saved: SavedDocument[dict], entries: NativeEntries, prospective: list[AttachedBinding[dict]],
    ) -> NativeEntries:
        return await compilation.compose_entries(
            self.db, saved.recorded, [binding.private for binding in prospective],
            source_entries=entries, document_v1=True,
        )


def _slot_summary(slot: dict) -> PresetTargetSlot:
    # Only public position metadata belongs in the workspace contract.
    summary: PresetTargetSlot = {
        "pointer": slot["pointer"], "field": slot["field"], "shape": slot["shape"],
        "path_name": slot["path_name"], "hop_index": slot["hop_index"],
    }
    if "peer_index" in slot:
        summary["peer_index"] = slot["peer_index"]
    if "target_index" in slot:
        summary["target_index"] = slot["target_index"]
    if "target_kind" in slot:
        summary["target_kind"] = slot["target_kind"]
    if "portable_only" in slot:
        summary["portable_only"] = slot["portable_only"]
    return summary


def _target_summary(target: dict) -> PresetTarget:
    return {"index": target["index"], "pointer": target["pointer"], "name": target["name"],
            "kind": target["kind"], "slots": [_slot_summary(slot) for slot in target["slots"]]}


def _binding(row: dict) -> AttachedBinding[dict]:
    return AttachedBinding(row["block_id"], row["target_pointer"], row)


def _portable_only(entries: NativeEntries, pointer: str | None) -> bool:
    return pointer is not None and any(
        slot["pointer"] == pointer and slot.get("portable_only")
        for target in public_native_preset_targets(entries) for slot in target["slots"]
    )


def _choice(row: dict) -> CandidateListing:
    slot = PORTABLE_SLOTS.get(row["kind"])
    if slot is not None:
        field, shape, mode = slot
        return CandidateListing(row["id"], row["name"], row["kind"], row["engine"], row["revision"],
                                lambda: shape, placement=(field, mode))
    return CandidateListing(
        row["id"], row["name"], row["kind"], row["engine"], row["revision"],
        partial(_public_value_shape, row["encrypted_document"]),
    )


async def list_saved_bindings(db: AsyncSession, config_id: str) -> BindingWorkspace:
    return await application.list_saved_bindings(SqlPresetBindings(db), config_id)


async def draft_references(db: AsyncSession, saved: dict, entries: NativeEntries, changes: list[dict]) -> list[dict]:
    return await application.draft_references(
        SqlPresetBindings(db), saved["id"], SavedDocument(saved["revision"], saved), entries, changes,
    )


async def preview_document_binding_changes(
    db: AsyncSession, saved: dict, source_entries: NativeEntries, changes: list[dict], *, render: bool = False,
) -> dict:
    plan = await application.plan_draft_bindings(
        SqlPresetBindings(db), saved["id"], SavedDocument(saved["revision"], saved), source_entries, changes, render=render,
    )
    result: dict = {
        "workspace": plan.workspace, "preview": plan.preview, "normalized": plan.normalized,
        "retained": [binding.private for binding in plan.retained],
    }
    if plan.compiled is not None:
        result["compiled_entries"] = plan.compiled
    return result


def _public_value_shape(ciphertext: str) -> str:
    """Reveal only a protected block's coarse JSON type, never its body.

    A whole-value reference can expand to a different shape; mark it unknown
    instead of misleading the form selector. Trusted composition checks it.
    """
    try:
        value = json.loads(decrypt_private_key(ciphertext))
    except (ValueError, TypeError, json.JSONDecodeError):
        return "unknown"
    if isinstance(value, dict):
        if set(value) == {"$concat"}:
            return "array"
        return "object"
    if isinstance(value, list):
        return "array"
    if isinstance(value, str):
        try:
            return "unknown" if parse_reference(value) is not None else "string"
        except CompositionError:
            return "unknown"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float)):
        return "number"
    return "null" if value is None else "unknown"

async def preview_attach(
    db: AsyncSession, config_id: str, config_revision: int, block_id: str, block_revision: int, *,
    insertion_mode: str = "append", target_pointer: str | None = None,
) -> dict:
    request = AttachRequest(config_id, config_revision, block_id, block_revision, insertion_mode, target_pointer)
    return await application.preview_attach(SqlPresetBindings(db), request)


async def attach(
    db: AsyncSession, config_id: str, config_revision: int, block_id: str, block_revision: int, *,
    pin: bool, insertion_mode: str = "append", target_pointer: str | None = None,
) -> dict:
    request = AttachRequest(config_id, config_revision, block_id, block_revision, insertion_mode, target_pointer)
    return await application.attach(SqlPresetBindings(db), request, pin=pin)


async def detach(db: AsyncSession, config_id: str, config_revision: int, block_id: str) -> dict:
    return await application.detach(SqlPresetBindings(db), config_id, config_revision, block_id)
