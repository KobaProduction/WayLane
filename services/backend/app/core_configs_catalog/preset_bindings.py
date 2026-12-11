"""Engine-aware, protected whole-value preset references in saved BlazeCore Cores.

Saved documents contain no expanded block secrets: references live in the
binding catalog, while trusted composition runs on explicit Node assignment.
"""

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.composable_presets import application as presets, repository as blocks
from app.composable_presets.domain import CompositionError
from app.core_configs_catalog import repository as cores
from app.core_configs_catalog.preset_composition import (
    NATIVE_BLOCK_KINDS,
    merge_native_blocks,
    public_native_block_names,
)
from app.db.base import begin_immediate_if_sqlite
from app.node_blazecore_native import decode_native_entries
from app.node_blazecore_xhttp_publication import decode_xhttp_publications, validate_xhttp_publications


class BindingConflict(ValueError):
    """Saved revisions or ownership conditions no longer match."""


def _compatible(row: dict) -> bool:
    return row["engine"] in {"any", "blazecore"} and row["kind"] in NATIVE_BLOCK_KINDS


async def list_saved_bindings(db: AsyncSession, config_id: str) -> dict:
    saved = await cores.saved_row(db, config_id)
    if saved is None:
        raise BindingConflict("Saved BlazeCore configuration does not exist")
    attached = await cores.list_preset_bindings(db, config_id)
    choices = await blocks.list_blocks(db)
    attached_ids = {row["block_id"] for row in attached}
    return {
        "config_id": config_id, "revision": saved["revision"],
        "bindings": [{
            "block_id": row["block_id"], "name": row["block_name"],
            "kind": row["block_kind"], "engine": row["block_engine"],
            "pinned_revision": row["pinned_revision"], "current_revision": row["block_revision"],
            "stale": row["pinned_revision"] is not None and row["pinned_revision"] != row["block_revision"],
        } for row in attached],
        "candidates": [{
            "id": row["id"], "name": row["name"], "kind": row["kind"],
            "engine": row["engine"], "revision": row["revision"],
            "compatible": _compatible(row) and row["id"] not in attached_ids,
            "reason": ("already_bound" if row["id"] in attached_ids else
                       "engine_mismatch" if row["engine"] not in {"any", "blazecore"} else
                       "unsupported_kind" if row["kind"] not in NATIVE_BLOCK_KINDS else None),
        } for row in choices],
    }


async def _expand(db: AsyncSession, block_id: str, expected_block_revision: int | None) -> tuple[str, object, dict]:
    block = await blocks.read_block(db, block_id, lock=True)
    if block is None:
        raise BindingConflict("Selected protected preset block no longer exists")
    if expected_block_revision is not None and block["revision"] != expected_block_revision:
        raise BindingConflict("Preset block changed; reload its current revision")
    if not _compatible(block):
        raise ValueError("Preset block engine or kind is incompatible with BlazeCore")
    # The entire reference occupies one JSON string value and is expanded only
    # inside the trusted Backend. Its private resolved content never goes to UI.
    ref = f"%preset:block:{block_id}@{block['revision']}%"
    material = await presets.resolve_for_node(db, ref, "blazecore")
    return block["kind"], material, block


async def _compose(db: AsyncSession, saved: dict, bindings: list[dict], *,
                   extra: tuple[str, object] | None = None) -> list[dict]:
    original = decode_native_entries(saved["encrypted_native_config"])
    parts = []
    for binding in bindings:
        kind, material, _ = await _expand(db, binding["block_id"], binding["pinned_revision"])
        parts.append((kind, material))
    if extra is not None:
        parts.append(extra)
    merged = merge_native_blocks(original, parts)
    publication = decode_xhttp_publications(saved["encrypted_xhttp_publications"])
    validate_xhttp_publications(merged, publication)
    return merged


async def preview_attach(db: AsyncSession, config_id: str,
                         config_revision: int, block_id: str, block_revision: int) -> dict:
    saved = await cores.saved_row(db, config_id)
    if saved is None or saved["revision"] != config_revision:
        raise BindingConflict("Saved Core changed; reload before attaching preset")
    bindings = await cores.list_preset_bindings(db, config_id)
    if any(row["block_id"] == block_id for row in bindings):
        raise BindingConflict("Preset is already attached to this Core")
    kind, material, block = await _expand(db, block_id, block_revision)
    await _compose(db, saved, bindings, extra=(kind, material))
    return {
        "config_id": config_id, "core_revision": config_revision,
        "block_id": block_id, "block_revision": block["revision"],
        "block_name": block["name"], "kind": kind, "engine": block["engine"],
        "added_entries": public_native_block_names(kind, material),
        "runtime_state": "not_queued", "requires_manual_node_apply": True,
    }


async def attach(db: AsyncSession, config_id: str, config_revision: int,
                 block_id: str, block_revision: int, *, pin: bool) -> dict:
    await begin_immediate_if_sqlite(db)
    preview = await preview_attach(db, config_id, config_revision, block_id, block_revision)
    try:
        changed = await cores.insert_preset_binding(
            db, config_id=config_id, expected_revision=config_revision, block_id=block_id,
            pinned_revision=block_revision if pin else None,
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
    if not await cores.remove_preset_binding(db, config_id=config_id,
                                              expected_revision=config_revision, block_id=block_id):
        raise BindingConflict("Preset is not attached or Core revision changed")
    return {"config_id": config_id, "revision": config_revision + 1,
            "runtime_state": "not_queued", "requires_manual_node_apply": True}


async def compiled_saved_entries(db: AsyncSession, saved: dict) -> list[dict]:
    """Private Node-facing composition; never return from an HTTP controller."""
    binding_rows = await cores.list_preset_bindings(db, saved["id"])
    try:
        return await _compose(db, saved, binding_rows)
    except (CompositionError, ValueError) as exc:
        raise BindingConflict("Bound preset is stale, unavailable or invalid; inspect saved Core bindings") from exc
