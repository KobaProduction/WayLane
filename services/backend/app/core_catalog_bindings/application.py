"""Plan and mutate a protected binding without exposing its resolved material."""

from collections.abc import Iterable

from .domain import (
    AttachedBinding,
    AttachRequest,
    BindingConflict,
    BindingWorkspace,
    BoundReference,
    CandidateListing,
    DraftBindingPlan,
    ExpandedBlock,
    Placement,
    ProtectedPart,
    ProtectedPlacement,
    SavedDocument,
    StagedCompilationPart,
    check_unique_target,
    enforce_protected_tls_placement,
)
from .ports import (
    NativeEntries,
    PresetDraftPlanning,
    PresetPlanning,
    PresetWorkspace,
    PresetWriting,
    ProtectedResolution,
)


def _preview_result[Material](
    request: AttachRequest,
    block: ExpandedBlock[Material],
    placement: Placement,
    added: list[dict[str, str]],
) -> dict:
    return {
        "config_id": request.config_id,
        "core_revision": request.config_revision,
        "block_id": request.block_id,
        "block_revision": block.revision,
        "block_name": block.name,
        "kind": block.kind,
        "engine": block.engine,
        "added_entries": added,
        "insertion_mode": placement.mode,
        "target_pointer": placement.pointer,
        "runtime_state": "not_queued",
        "requires_manual_node_apply": True,
    }


async def preview_attach[Recorded, Binding, Material](
    ports: PresetPlanning[Recorded, Binding, Material],
    request: AttachRequest,
) -> dict:
    ports.assert_target(request.insertion_mode, request.pointer)
    saved = await ports.load_document(request.config_id)
    if saved is None or saved.revision != request.config_revision:
        raise BindingConflict("Saved Core changed; reload before attaching preset")
    pointer = request.pointer
    if pointer:
        pointer = ports.canonical_pointer(ports.source(saved), pointer)
    bindings = await ports.attached(request.config_id)
    check_unique_target(bindings, request.block_id, pointer)
    entries = ports.source(saved)
    identity = ports.target_identity(entries, pointer) if pointer is not None else None
    placement = Placement(request.insertion_mode, pointer, identity)
    block = await ports.expand(request, placement, entries)
    await ports.validate(saved, bindings, block, placement)
    added = ports.public_append_names(block) if placement.mode == "append" else []
    return _preview_result(request, block, placement, added)


async def attach[Recorded, Binding, Material](
    ports: PresetWriting[Recorded, Binding, Material],
    request: AttachRequest,
    *,
    pin: bool,
) -> dict:
    await ports.lock_for_write()
    preview = await preview_attach(ports, request)
    saved = await ports.load_document(request.config_id)
    if saved is None:
        raise BindingConflict("Saved BlazeCore configuration no longer exists")
    pointer = preview["target_pointer"]
    identity = ports.target_identity(ports.source(saved), pointer) if pointer is not None else None
    pinned = request.block_revision if pin else None
    if not await ports.bind(request, Placement(request.insertion_mode, pointer, identity), pinned):
        raise BindingConflict("Saved Core revision changed during preset attachment")
    return {**preview, "core_revision": request.config_revision + 1, "pinned_revision": pinned}


async def detach[Recorded, Binding, Material](
    ports: PresetWriting[Recorded, Binding, Material],
    config_id: str,
    revision: int,
    block_id: str,
) -> dict:
    await ports.lock_for_write()
    saved = await ports.load_document(config_id)
    if saved is None or saved.revision != revision:
        raise BindingConflict("Saved Core changed; reload before detaching preset")
    ports.source(saved)  # Reject old formats before a successful unlink can mutate them.
    if not await ports.unbind(config_id, revision, block_id):
        raise BindingConflict("Preset is not attached or Core revision changed")
    return {
        "config_id": config_id,
        "revision": revision + 1,
        "runtime_state": "not_queued",
        "requires_manual_node_apply": True,
    }


def _workspace[Recorded, Binding](
    ports: PresetWorkspace[Recorded, Binding],
    config_id: str,
    revision: int,
    entries: NativeEntries,
    bindings: list[AttachedBinding[Binding]],
    choices: list[CandidateListing],
) -> BindingWorkspace:
    targets = ports.public_targets(entries)
    slot_fields = {slot["field"] for target in targets for slot in target["slots"]}
    attached_ids = {item.block_id for item in bindings}
    kinds = ports.native_append_kinds()
    return {
        "config_id": config_id,
        "revision": revision,
        "targets": targets,
        "bindings": [ports.binding_listing(item).public() for item in bindings],
        "candidates": [choice.public(attached_ids, kinds, slot_fields=slot_fields) for choice in choices],
    }


async def list_saved_bindings[Recorded, Binding](
    ports: PresetWorkspace[Recorded, Binding],
    config_id: str,
) -> BindingWorkspace:
    saved = await ports.load_document(config_id)
    if saved is None:
        raise BindingConflict("Saved BlazeCore configuration does not exist")
    bindings, choices = await ports.attached(config_id), await ports.candidates()
    return _workspace(ports, config_id, saved.revision, ports.source(saved), bindings, choices)


async def _stage_draft_attach[Recorded, Binding, Material](
    ports: PresetDraftPlanning[Recorded, Binding, Material],
    config_id: str,
    revision: int,
    entries: NativeEntries,
    prospective: list[AttachedBinding[Binding]],
    change: dict,
) -> tuple[AttachedBinding[Binding], dict, dict]:
    block_id = str(change["block_id"])
    placement = _draft_placement(ports, entries, prospective, block_id, change)
    request = AttachRequest(
        config_id, revision, block_id, change["expected_block_revision"], placement.mode, placement.pointer
    )
    block = await ports.expand(request, placement, entries)
    pinned = block.revision if change["pin"] else None
    attached = ports.planned_attachment(block_id, block, placement, pinned)
    added = ports.public_append_names(block) if placement.mode == "append" else []
    preview = _preview_result(request, block, placement, added)
    del preview["engine"]  # The existing draft preview contract omits this field.
    return attached, _normalized_draft_attachment(block_id, pinned, placement), preview


def _draft_placement[Recorded, Binding, Material](
    ports: PresetDraftPlanning[Recorded, Binding, Material],
    entries: NativeEntries,
    prospective: list[AttachedBinding[Binding]],
    block_id: str,
    change: dict,
) -> Placement:
    if any(item.block_id == block_id for item in prospective):
        raise BindingConflict("Preset block is already attached to this Core")
    mode, pointer = change["insertion_mode"], change.get("target_pointer")
    if pointer:
        pointer = ports.canonical_pointer(entries, pointer)
    ports.assert_target(mode, pointer)
    if pointer is not None and any(item.pointer == pointer for item in prospective):
        raise BindingConflict("Preset target is already bound")
    identity = ports.target_identity(entries, pointer) if pointer is not None else None
    return Placement(mode, pointer, identity)


def _normalized_draft_attachment(block_id: str, pinned: int | None, placement: Placement) -> dict:
    return {
        "operation": "preset_binding_attach",
        "block_id": block_id,
        "pinned_revision": pinned,
        "insertion_mode": placement.mode,
        "target_pointer": placement.pointer,
        "target_identity": placement.identity,
    }


async def draft_references[Recorded, Binding, Material](
    ports: PresetDraftPlanning[Recorded, Binding, Material],
    config_id: str, saved: SavedDocument[Recorded], entries: NativeEntries, changes: list[dict],
) -> list[dict]:
    """Resolve staged references without compiling a preview or loading the entire preset catalog."""
    attached = await ports.draft_attached(config_id, saved)
    prospective, *_ = await _apply_draft_changes(ports, config_id, saved.revision, entries, attached, changes)
    return [ports.binding_listing(item).public() for item in prospective]


async def plan_draft_bindings[Recorded, Binding, Material](
    ports: PresetDraftPlanning[Recorded, Binding, Material],
    config_id: str,
    saved: SavedDocument[Recorded],
    entries: NativeEntries,
    changes: list[dict], *, render: bool = False,
) -> DraftBindingPlan[Binding]:
    attached = await ports.draft_attached(config_id, saved)
    prospective, normalized, detached, last_attach = await _apply_draft_changes(
        ports, config_id, saved.revision, entries, attached, changes
    )
    compiled = entries
    if changes or (render and prospective):
        compiled = await ports.validate_draft(saved, entries, prospective)
    workspace = _workspace(ports, config_id, saved.revision, entries, prospective, await ports.candidates())
    return DraftBindingPlan(
        workspace, last_attach, normalized, [row for row in attached if row.block_id not in detached],
        compiled if render else None,
    )


async def _apply_draft_changes[Recorded, Binding, Material](
    ports: PresetDraftPlanning[Recorded, Binding, Material],
    config_id: str,
    revision: int,
    entries: NativeEntries,
    attached: list[AttachedBinding[Binding]],
    changes: list[dict],
) -> tuple[list[AttachedBinding[Binding]], list[dict], set[str], dict | None]:
    prospective = list(attached)
    normalized: list[dict] = []
    detached: set[str] = set()
    last_attach: dict | None = None
    for change in changes:
        operation, block_id = change["operation"], str(change["block_id"])
        if operation == "preset_binding_detach":
            prospective = _detach_draft_binding(prospective, block_id)
            detached.add(block_id)
            normalized.append({"operation": operation, "block_id": block_id})
            continue
        if operation != "preset_binding_attach":
            raise ValueError("Unsupported preset binding Draft operation")
        binding, change_row, last_attach = await _stage_draft_attach(
            ports, config_id, revision, entries, prospective, change
        )
        prospective.append(binding)
        normalized.append(change_row)
    return prospective, normalized, detached, last_attach


def _detach_draft_binding[Binding](
    prospective: list[AttachedBinding[Binding]], block_id: str
) -> list[AttachedBinding[Binding]]:
    if not any(row.block_id == block_id for row in prospective):
        raise BindingConflict("Preset binding is not attached to this Core")
    return [row for row in prospective if row.block_id != block_id]


def _stage_protected_part[Material](
    ports: ProtectedResolution[Material],
    original: NativeEntries,
    part: ProtectedPart[Material],
    mode: str,
    pointer: str | None,
    appended: list[ProtectedPart[Material]],
    placed: list[ProtectedPlacement[Material]],
) -> None:
    if mode == "append":
        appended.append(part)
        return
    if pointer is None:
        raise BindingConflict("Protected native preset target is missing")
    enforce_protected_tls_placement(part.kind, mode, pointer, lambda path: ports.supports_tls_pair(original, path))
    semantic_kind = part.kind if ports.exclusive_slot(part.kind) else ""
    if any((semantic_kind or previous.kind) and _overlapping_slots(previous.pointer, pointer) for previous in placed):
        raise BindingConflict("Reusable block overlaps an existing protected target")
    placed.append(ProtectedPlacement(pointer, mode, part.material, semantic_kind))


def _overlapping_slots(left: str, right: str) -> bool:
    return left == right or left.startswith(right + "/") or right.startswith(left + "/")


async def compile_protected_bindings[Material](
    ports: ProtectedResolution[Material],
    original: NativeEntries,
    bindings: Iterable[BoundReference],
    *,
    extra: StagedCompilationPart[Material] | None = None,
) -> NativeEntries:
    """Resolve protected parts in order; append whole blocks before any overlays."""
    appended: list[ProtectedPart[Material]] = []
    overlays: list[ProtectedPlacement[Material]] = []
    for binding in bindings:
        part, mode, pointer = await _resolve_protected_binding(ports, original, binding)
        _stage_protected_part(ports, original, part, mode, pointer, appended, overlays)
    if extra is not None:
        part, mode, pointer = _validate_extra_protected(ports, original, extra)
        _stage_protected_part(ports, original, part, mode, pointer, appended, overlays)
    merged = ports.merge_append(original, appended)
    for placement in overlays:
        merged = ports.overlay(merged, placement)
    ports.verify_compilation(merged)
    return merged


async def _resolve_protected_binding[Material](
    ports: ProtectedResolution[Material], original: NativeEntries, binding: BoundReference
) -> tuple[ProtectedPart[Material], str, str | None]:
    mode, pointer = binding["insertion_mode"], binding["target_pointer"]
    ports.assert_overlay(mode, pointer)
    if mode != "append" and (pointer is None or binding["target_identity"] != ports.target_identity(original, pointer)):
        raise BindingConflict("Protected native preset target identity changed; reattach the binding")
    part = await ports.resolve(
        binding["block_id"], binding["pinned_revision"], append=mode == "append", source=original, pointer=pointer
    )
    return part, mode, pointer


def _validate_extra_protected[Material](
    ports: ProtectedResolution[Material], original: NativeEntries, extra: StagedCompilationPart[Material]
) -> tuple[ProtectedPart[Material], str, str | None]:
    kind, material, mode, pointer, identity = extra
    ports.assert_overlay(mode, pointer)
    if mode != "append" and (pointer is None or identity != ports.target_identity(original, pointer)):
        raise BindingConflict("Protected native preset target identity changed; reload")
    return ProtectedPart(kind, material), mode, pointer
