"""Engine-aware, protected whole-value preset references in saved BlazeCore Cores.

Saved documents contain no expanded block secrets: references live in the
binding catalog, while trusted composition runs on explicit Node assignment.
"""

from typing import cast

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_native_gate.adapters.document import decode_native_entries, validate_native_entries
from app.blazecore_xhttp.adapters import decode_xhttp_publications, validate_xhttp_publications
from app.composable_presets import adapters as presets
from app.composable_presets.adapters import repository as blocks
from app.composable_presets.domain import CompositionError
from app.composable_presets.domain.semantics import PORTABLE_VLESS, is_portable_kind
from app.core_catalog_bindings.application import compile_protected_bindings
from app.core_catalog_bindings.domain import (
    BindingConflict,
    BoundReference,
    ProtectedPart,
    ProtectedPlacement,
    admit_protected_reference,
    check_protected_revision,
    enforce_protected_tls_shape,
)
from app.core_catalog_fields.domain.codec import project_record
from app.core_configs_catalog.adapters import repository as cores
from app.core_configs_catalog.adapters.document import read_source
from app.core_configs_catalog.adapters.portable_presets import blaze_projection
from app.core_configs_catalog.adapters.preset_overlays import apply_overlay, check_overlay, target_identity
from app.core_configs_catalog.domain.owner_pointer import compatible_tls_pair_target, pointer_tokens
from app.core_configs_catalog.domain.preset_composition import (
    NATIVE_BLOCK_KINDS,
    merge_native_blocks,
)
from app.core_configs_catalog.domain.preset_targets import public_native_preset_targets
from app.db.composable_presets import blazecore_preset_bindings as links, composable_preset_blocks as catalog
from app.tls_material.adapters.pems import validate_certificate_pair
from app.tls_material.domain import TlsPresetError


def _wireguard_slot(source: list[dict], pointer: str | None) -> bool:
    if pointer is None:
        return False
    return any(slot["pointer"] == pointer and slot["field"].startswith("wg.")
               for target in public_native_preset_targets(source) for slot in target["slots"])


def _saved_document_entries(saved: dict) -> list[dict]:
    try:
        return project_record(read_source(saved["encrypted_native_config"]))
    except (TypeError, KeyError, ValueError):
        raise BindingConflict("Saved profile is not a modern BlazeCore JSON v1 document") from None


def _verify_resolved_tls_pair(material: object) -> None:
    pair = material if isinstance(material, dict) else {}
    enforce_protected_tls_shape(
        pair.keys(), {name for name in ("cert", "key") if isinstance(pair.get(name), str)},
    )
    try:
        validate_certificate_pair(pair["cert"], pair["key"])
    except TlsPresetError as exc:
        raise ValueError("Protected TLS pair is invalid") from exc


async def _expand(db: AsyncSession, block_id: str, expected_block_revision: int | None, *,
                  append: bool = True, source: list[dict] | None = None,
                  pointer: str | None = None, lock: bool = True) -> tuple[str, object, dict]:
    block = await blocks.read_block(db, block_id, lock=lock)
    if block is None:
        raise BindingConflict("Selected protected preset block no longer exists")
    revision = block["revision"]
    check_protected_revision(revision, expected_block_revision)
    admission = admit_protected_reference(
        block["engine"], block["kind"], append=append, append_kinds=NATIVE_BLOCK_KINDS,
        has_wireguard_slot=lambda: source is not None and _wireguard_slot(source, pointer),
    )
    # The entire reference occupies one JSON string value and is expanded only
    # inside the trusted Backend. Its private resolved content never goes to UI.
    ref = f"%preset:block:{block_id}@{revision}%"
    material = await presets.resolve_for_node(db, ref, admission.engine, lock=lock and admission.requires_tls_pair)
    if admission.requires_tls_pair:
        _verify_resolved_tls_pair(material)
    return block["kind"], material, block


class _ProtectedCompiler:
    def __init__(self, db: AsyncSession, recorded: dict, document_v1: bool, *, lock: bool = True) -> None:
        self.db = db
        self.recorded = recorded
        self.document_v1 = document_v1
        self.lock = lock

    def assert_overlay(self, mode: str, pointer: str | None) -> None:
        check_overlay(mode, pointer)

    def target_identity(self, source: list[dict], pointer: str) -> str:
        return target_identity(source, pointer)

    def supports_tls_pair(self, source: list[dict], pointer: str) -> bool:
        return compatible_tls_pair_target(source, pointer)

    async def resolve(
        self, block_id: str, pinned: int | None, *, append: bool,
        source: list[dict], pointer: str | None,
    ) -> ProtectedPart[object]:
        kind, material, _ = await _expand(self.db, block_id, pinned, append=append, source=source, pointer=pointer, lock=self.lock)
        return ProtectedPart(kind, material)

    def exclusive_slot(self, kind: str) -> bool:
        return is_portable_kind(kind)

    def merge_append(self, source: list[dict], parts: list[ProtectedPart[object]]) -> list[dict]:
        return merge_native_blocks(source, [(part.kind, part.material) for part in parts], validate=validate_native_entries)

    def overlay(self, current: list[dict], placement: ProtectedPlacement[object]) -> list[dict]:
        material = placement.material
        if placement.kind:
            material = blaze_projection(current, placement.kind, placement.pointer, placement.mode, material)
            if placement.kind == PORTABLE_VLESS:
                self._check_vless_publication(placement.pointer, placement.material)
        return apply_overlay(current, pointer=placement.pointer, mode=placement.mode, material=material)

    def _check_vless_publication(self, pointer: str, validated_material: object) -> None:
        name = pointer_tokens(pointer)[1]
        publications = decode_xhttp_publications(self.recorded["encrypted_xhttp_publications"])
        assert isinstance(validated_material, dict)
        if any(item.name == name and item.client_encryption != validated_material["encryption"] for item in publications):
            raise BindingConflict("Reusable VLESS encryption does not match the saved public XHTTP client settings")

    def verify_compilation(self, result: list[dict]) -> None:
        # Validated plaintext exists only on this private Node-facing path.
        from app.blazecore_native_gate.adapters.document import validate_document_entries, validate_native_entries

        validate = validate_document_entries if self.document_v1 else validate_native_entries
        validate(result, {})
        publication = decode_xhttp_publications(self.recorded["encrypted_xhttp_publications"])
        validate_xhttp_publications(result, publication)


async def document_bindings(db, ids):
    if not ids:
        return {}
    query = select(links, catalog.c.kind, catalog.c.dependencies).select_from(links.join(catalog))
    query = query.where(links.c.config_id.in_(ids)).order_by(links.c.created_at, links.c.block_id)
    grouped = {}
    for binding in (await db.execute(query)).mappings():
        grouped.setdefault(binding["config_id"], []).append(dict(binding))
    return grouped


async def compose_entries(db: AsyncSession, saved: dict, bindings: list[dict], *,
                         extra: tuple[str, object, str, str | None, str | None] | None = None,
                         source_entries: list[dict] | None = None, document_v1: bool = False,
                         lock: bool = True) -> list[dict]:
    if source_entries is not None:
        original = source_entries
    elif document_v1:
        original = _saved_document_entries(saved)
    else:
        original = decode_native_entries(saved["encrypted_native_config"])
    return await compile_protected_bindings(
        _ProtectedCompiler(db, saved, document_v1, lock=lock), original, cast(list[BoundReference], bindings), extra=extra,
    )


async def compiled_saved_entries(db: AsyncSession, saved: dict, *, document_v1: bool = False) -> list[dict]:
    """Private Node-facing composition; never return from an HTTP controller."""
    binding_rows = await cores.list_preset_bindings(db, saved["id"])
    try:
        return await compose_entries(db, saved, binding_rows, document_v1=document_v1)
    except (CompositionError, ValueError) as exc:
        raise BindingConflict("Bound preset is stale, unavailable or invalid; inspect saved Core bindings") from exc
