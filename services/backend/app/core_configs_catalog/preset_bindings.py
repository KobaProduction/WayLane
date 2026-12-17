"""Engine-aware, protected whole-value preset references in saved BlazeCore Cores.

Saved documents contain no expanded block secrets: references live in the
binding catalog, while trusted composition runs on explicit Node assignment.
"""

import json

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.composable_presets import application as presets, repository as blocks
from app.composable_presets.domain import CompositionError, parse_reference
from app.core_configs_catalog import repository as cores
from app.core_configs_catalog.preset_composition import (
    NATIVE_BLOCK_KINDS,
    merge_native_blocks,
    public_native_block_names,
)
from app.core_configs_catalog.preset_overlays import (
    apply_overlay,
    check_overlay,
    compatible_tls_pair_target,
    target_identity,
)
from app.core_configs_catalog.preset_targets import public_native_preset_targets
from app.db.base import begin_immediate_if_sqlite
from app.core_configs_catalog.document import project_record, read_source
from app.node_blazecore_native import decode_native_entries
from app.node_blazecore_xhttp_publication import decode_xhttp_publications, validate_xhttp_publications
from app.operation.tls_presets import TlsPresetError, decrypt_private_key, validate_certificate_pair


class BindingConflict(ValueError):
    """Saved revisions or ownership conditions no longer match."""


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


def _compatible(row: dict) -> bool:
    return row["engine"] in {"any", "blazecore"} and row["kind"] in NATIVE_BLOCK_KINDS


def _wireguard_slot(source: list[dict], pointer: str | None) -> bool:
    if pointer is None:
        return False
    return any(slot["pointer"] == pointer and slot["field"].startswith("wg.")
               for target in public_native_preset_targets(source) for slot in target["slots"])


def _public_workspace(saved: dict, source_entries: list[dict],
                      attached: list[dict], choices: list[dict]) -> dict:
    """Expose only candidate metadata, safe pointers and binding identities."""
    config_id = saved["id"]
    targets = public_native_preset_targets(source_entries)
    has_wg_slots = any(slot["field"].startswith("wg.") for target in targets for slot in target["slots"])
    attached_ids = {row["block_id"] for row in attached}
    return {
        "config_id": config_id, "revision": saved["revision"], "targets": targets,
        "bindings": [{
            "block_id": row["block_id"], "name": row["block_name"],
            "kind": row["block_kind"], "engine": row["block_engine"],
            "pinned_revision": row["pinned_revision"], "current_revision": row["block_revision"],
            "stale": row["pinned_revision"] is not None and row["pinned_revision"] != row["block_revision"],
            "insertion_mode": row["insertion_mode"], "target_pointer": row["target_pointer"],
        } for row in attached],
        "candidates": [{
            "id": row["id"], "name": row["name"], "kind": row["kind"],
            "engine": row["engine"], "revision": row["revision"],
            "value_shape": _public_value_shape(row["encrypted_document"]),
            "compatible": _compatible(row) and row["id"] not in attached_ids,
            "overlay_compatible": (row["engine"] in {"any", "blazecore"} or
                                   row["engine"] == "wg" and has_wg_slots) and row["id"] not in attached_ids,
            "overlay_reason": ("already_bound" if row["id"] in attached_ids else
                               "engine_mismatch" if row["engine"] not in {"any", "blazecore"}
                               and not (row["engine"] == "wg" and has_wg_slots) else None),
            "reason": ("already_bound" if row["id"] in attached_ids else
                       "engine_mismatch" if row["engine"] not in {"any", "blazecore"} else
                       "unsupported_kind" if row["kind"] not in NATIVE_BLOCK_KINDS else None),
        } for row in choices],
    }


def _saved_document_entries(saved: dict) -> list[dict]:
    try:
        return project_record(read_source(saved["encrypted_native_config"]))
    except (TypeError, KeyError, ValueError):
        raise BindingConflict("Saved profile is not a modern BlazeCore JSON v1 document") from None


async def list_saved_bindings(db: AsyncSession, config_id: str) -> dict:
    saved = await cores.saved_row(db, config_id)
    if saved is None:
        raise BindingConflict("Saved BlazeCore configuration does not exist")
    attached = await cores.list_preset_bindings(db, config_id)
    choices = await blocks.list_blocks(db)
    return _public_workspace(
        saved, _saved_document_entries(saved), attached, choices,
    )


async def _expand(db: AsyncSession, block_id: str, expected_block_revision: int | None, *,
                  append: bool = True, source: list[dict] | None = None,
                  pointer: str | None = None) -> tuple[str, object, dict]:
    block = await blocks.read_block(db, block_id, lock=True)
    if block is None:
        raise BindingConflict("Selected protected preset block no longer exists")
    if expected_block_revision is not None and block["revision"] != expected_block_revision:
        raise BindingConflict("Preset block changed; reload its current revision")
    native_wg = block["engine"] == "wg"
    if (native_wg and (append or source is None or not _wireguard_slot(source, pointer)) or
            block["engine"] not in {"any", "blazecore", "wg"} or
            append and block["kind"] not in NATIVE_BLOCK_KINDS):
        raise ValueError("Preset block engine or target is incompatible with BlazeCore")
    # The entire reference occupies one JSON string value and is expanded only
    # inside the trusted Backend. Its private resolved content never goes to UI.
    ref = f"%preset:block:{block_id}@{block['revision']}%"
    material = await presets.resolve_for_node(db, ref, "wg" if native_wg else "blazecore")
    if block["kind"] == "tls-pair":
        if (not isinstance(material, dict) or set(material) != {"cert", "key"}
                or not isinstance(material["cert"], str)
                or not isinstance(material["key"], str)):
            raise ValueError("Protected TLS pair must contain certificate and private key")
        try:
            validate_certificate_pair(material["cert"], material["key"])
        except TlsPresetError as exc:
            raise ValueError("Protected TLS pair is invalid") from exc
    return block["kind"], material, block


async def _compose(db: AsyncSession, saved: dict, bindings: list[dict], *,
                   extra: tuple[str, object, str, str | None, str | None] | None = None,
                   source_entries: list[dict] | None = None, document_v1: bool = False) -> list[dict]:
    if source_entries is not None:
        original = source_entries
    elif document_v1:
        original = _saved_document_entries(saved)
    else:
        original = decode_native_entries(saved["encrypted_native_config"])

    def admit_overlay(kind: str, mode: str, pointer: str) -> None:
        tls_pointer = any(f"/{target}/" in pointer for target in ("tls_targets", "sni_targets"))
        if kind == "tls-pair":
            if mode != "merge" or not compatible_tls_pair_target(original, pointer):
                raise BindingConflict("TLS pair must merge into a supported existing native TLS target")
        elif tls_pointer:
            raise BindingConflict("Use a protected TLS pair block for native certificate targets")

    parts: list[tuple[str, object]] = []
    overlays: list[tuple[str, str, object]] = []
    for binding in bindings:
        mode = binding["insertion_mode"]
        pointer = binding["target_pointer"]
        check_overlay(mode, pointer)
        if mode != "append" and (pointer is None or binding["target_identity"] != target_identity(original, pointer)):
            raise BindingConflict("Protected native preset target identity changed; reattach the binding")
        kind, material, _ = await _expand(
            db, binding["block_id"], binding["pinned_revision"], append=mode == "append",
            source=original, pointer=pointer,
        )
        if mode == "append":
            parts.append((kind, material))
        else:
            if pointer is None:
                raise BindingConflict("Protected native preset target is missing")
            admit_overlay(kind, mode, pointer)
            overlays.append((pointer, mode, material))
    if extra is not None:
        kind, material, mode, pointer, identity = extra
        check_overlay(mode, pointer)
        if mode != "append" and (pointer is None or identity != target_identity(original, pointer)):
            raise BindingConflict("Protected native preset target identity changed; reload")
        if mode == "append":
            parts.append((kind, material))
        else:
            if pointer is None:
                raise BindingConflict("Protected native preset target is missing")
            admit_overlay(kind, mode, pointer)
            overlays.append((pointer, mode, material))
    merged = merge_native_blocks(original, parts)
    for pointer, mode, material in overlays:
        merged = apply_overlay(merged, pointer=pointer, mode=mode, material=material)
    # The source document remains independently valid. Expanded secrets never
    # appear in public saved-Core GET, preview, or error responses.
    from app.node_blazecore_native import validate_document_entries, validate_native_entries
    validate = validate_document_entries if document_v1 else validate_native_entries
    validate(merged, {})
    publication = decode_xhttp_publications(saved["encrypted_xhttp_publications"])
    validate_xhttp_publications(merged, publication)
    return merged


async def preview_attach(db: AsyncSession, config_id: str,
                         config_revision: int, block_id: str, block_revision: int, *,
                         insertion_mode: str = "append", target_pointer: str | None = None) -> dict:
    from app.core_configs_catalog.preset_overlays import named_pointer

    check_overlay(insertion_mode, target_pointer)
    saved = await cores.saved_row(db, config_id)
    if saved is None or saved["revision"] != config_revision:
        raise BindingConflict("Saved Core changed; reload before attaching preset")
    if target_pointer:
        target_pointer = named_pointer(_saved_document_entries(saved), target_pointer)
    bindings = await cores.list_preset_bindings(db, config_id)
    if any(row["block_id"] == block_id for row in bindings):
        raise BindingConflict("Preset is already attached to this Core")
    if target_pointer is not None and any(row["target_pointer"] == target_pointer for row in bindings):
        raise BindingConflict("Target already contains a protected preset overlay")
    identity = (target_identity(_saved_document_entries(saved), target_pointer)
                if target_pointer is not None else None)
    kind, material, block = await _expand(
        db, block_id, block_revision, append=insertion_mode == "append",
        source=_saved_document_entries(saved), pointer=target_pointer,
    )
    await _compose(db, saved, bindings, extra=(kind, material, insertion_mode, target_pointer, identity), document_v1=True)
    return {
        "config_id": config_id, "core_revision": config_revision,
        "block_id": block_id, "block_revision": block["revision"],
        "block_name": block["name"], "kind": kind, "engine": block["engine"],
        "added_entries": public_native_block_names(kind, material) if insertion_mode == "append" else [],
        "insertion_mode": insertion_mode, "target_pointer": target_pointer,
        "runtime_state": "not_queued", "requires_manual_node_apply": True,
    }


async def preview_document_binding_changes(
    db: AsyncSession, saved: dict, source_entries: list[dict], changes: list[dict],
) -> dict:
    """Preview a binding Draft against the final native document; never expose material."""
    attached = (saved["renamed_bindings"] if "renamed_bindings" in saved
                else await cores.list_preset_bindings(db, saved["id"]))
    prospective = list(attached)
    normalized: list[dict] = []
    last_attach: dict | None = None

    for change in changes:
        operation = change["operation"]
        block_id = str(change["block_id"])
        if operation == "preset_binding_detach":
            if not any(row["block_id"] == block_id for row in prospective):
                raise BindingConflict("Preset binding is not attached to this Core")
            prospective = [row for row in prospective if row["block_id"] != block_id]
            normalized.append({"operation": operation, "block_id": block_id})
            continue
        if operation != "preset_binding_attach":
            raise ValueError("Unsupported preset binding Draft operation")
        if any(row["block_id"] == block_id for row in prospective):
            raise BindingConflict("Preset block is already attached to this Core")
        mode = change["insertion_mode"]
        from app.core_configs_catalog.preset_overlays import named_pointer

        pointer = change.get("target_pointer")
        if pointer:
            pointer = named_pointer(source_entries, pointer)
        check_overlay(mode, pointer)
        if pointer is not None and any(row["target_pointer"] == pointer for row in prospective):
            raise BindingConflict("Preset target is already bound")
        identity = target_identity(source_entries, pointer) if pointer is not None else None
        kind, material, block = await _expand(
            db, block_id, change["expected_block_revision"], append=mode == "append",
            source=source_entries, pointer=pointer,
        )
        pinned_revision = block["revision"] if change["pin"] else None
        prospective.append({
            "block_id": block_id, "pinned_revision": pinned_revision,
            "insertion_mode": mode, "target_pointer": pointer, "target_identity": identity,
            "block_name": block["name"], "block_kind": block["kind"],
            "block_engine": block["engine"], "block_revision": block["revision"],
        })
        normalized.append({
            "operation": operation, "block_id": block_id,
            "pinned_revision": pinned_revision, "insertion_mode": mode,
            "target_pointer": pointer, "target_identity": identity,
        })
        last_attach = {
            "config_id": saved["id"], "core_revision": saved["revision"],
            "block_id": block_id, "block_revision": block["revision"],
            "block_name": block["name"], "kind": kind,
            "added_entries": public_native_block_names(kind, material) if mode == "append" else [],
            "insertion_mode": mode, "target_pointer": pointer,
            "runtime_state": "not_queued", "requires_manual_node_apply": True,
        }
    if changes:
        await _compose(db, saved, prospective, source_entries=source_entries, document_v1=True)
    detached_ids = {change["block_id"] for change in normalized
                    if change["operation"] == "preset_binding_detach"}
    return {
        "workspace": _public_workspace(
            saved, source_entries, prospective, await blocks.list_blocks(db),
        ),
        "preview": last_attach,
        "normalized": normalized,
        "retained": [row for row in attached if row["block_id"] not in detached_ids],
    }


async def attach(db: AsyncSession, config_id: str, config_revision: int,
                 block_id: str, block_revision: int, *, pin: bool,
                 insertion_mode: str = "append", target_pointer: str | None = None) -> dict:
    await begin_immediate_if_sqlite(db)
    preview = await preview_attach(db, config_id, config_revision, block_id, block_revision,
                                   insertion_mode=insertion_mode, target_pointer=target_pointer)
    saved = await cores.saved_row(db, config_id)
    if saved is None:
        raise BindingConflict("Saved BlazeCore configuration no longer exists")
    target_pointer = preview["target_pointer"]
    identity = (target_identity(_saved_document_entries(saved), target_pointer)
                if target_pointer is not None else None)
    try:
        changed = await cores.insert_preset_binding(
            db, config_id=config_id, expected_revision=config_revision, block_id=block_id,
            pinned_revision=block_revision if pin else None,
            insertion_mode=insertion_mode, target_pointer=target_pointer, target_identity=identity,
        )
    except IntegrityError:
        await db.rollback()
        raise BindingConflict("Preset was already attached or Core was removed") from None
    if not changed:
        raise BindingConflict("Saved Core revision changed during preset attachment")
    return {**preview, "core_revision": config_revision + 1,
            "pinned_revision": block_revision if pin else None}


async def detach(db: AsyncSession, config_id: str, config_revision: int, block_id: str) -> dict:
    await begin_immediate_if_sqlite(db)
    saved = await cores.saved_row(db, config_id)
    if saved is None or saved["revision"] != config_revision:
        raise BindingConflict("Saved Core changed; reload before detaching preset")
    _saved_document_entries(saved)
    if not await cores.remove_preset_binding(db, config_id=config_id,
                                              expected_revision=config_revision, block_id=block_id):
        raise BindingConflict("Preset is not attached or Core revision changed")
    return {"config_id": config_id, "revision": config_revision + 1,
            "runtime_state": "not_queued", "requires_manual_node_apply": True}


async def compiled_saved_entries(db: AsyncSession, saved: dict, *, document_v1: bool = False) -> list[dict]:
    """Private Node-facing composition; never return from an HTTP controller."""
    binding_rows = await cores.list_preset_bindings(db, saved["id"])
    try:
        return await _compose(db, saved, binding_rows, document_v1=document_v1)
    except (CompositionError, ValueError) as exc:
        raise BindingConflict("Bound preset is stale, unavailable or invalid; inspect saved Core bindings") from exc
