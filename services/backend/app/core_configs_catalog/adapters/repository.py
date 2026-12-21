"""SQLAlchemy adapter for encrypted standalone BlazeCore configuration documents."""

import json
from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import delete, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_apply.domain import profile_blocks_modern_replacement
from app.core_catalog_records.domain import assignment_block_reason
from app.core_configs_catalog.domain import SavedConfigurationError, SavedRevisionConflict
from app.db.base import begin_immediate_if_sqlite
from app.db.composable_presets import blazecore_preset_bindings, composable_preset_blocks
from app.db.editor_history import remember, stage_sqlite_cascade
from app.db.models import (
    blazecore_saved_configs,
    node_agent_blazecore_desired,
    node_agent_blazecore_profiles,
    node_agent_registrations,
    node_xray_document_sources,
)


def metadata(row: dict) -> dict:
    return {key: row[key] for key in ("id", "name", "revision", "native_summary", "created_at", "updated_at")}


async def list_saved(db: AsyncSession, *, include_source: bool = False) -> list[dict]:
    columns = blazecore_saved_configs.c
    stmt = select(columns.id, columns.name, columns.revision, columns.native_summary, columns.created_at, columns.updated_at)
    stmt = stmt.where(columns.archived_at.is_(None))
    if include_source:
        stmt = stmt.add_columns(columns.encrypted_native_config)
    rows = (await db.execute(stmt.order_by(columns.name, columns.id))).mappings().all()
    return [dict(row) for row in rows]


async def saved_row(db: AsyncSession, config_id: str) -> dict | None:
    if config_id == "new":
        # Read-only editor projections for an unsaved document, never a persisted identifier.
        from app.core_configs_catalog.adapters.document import encode_source

        return {"id": "new", "name": "", "revision": 1,
                "encrypted_native_config": encode_source([]), "encrypted_xhttp_publications": None,
                "native_summary": {"listener_count": 0, "names": [], "ports": []},
                "created_at": None, "updated_at": None}
    row = (await db.execute(select(blazecore_saved_configs).where(
        blazecore_saved_configs.c.id == config_id
    ))).mappings().one_or_none()
    return dict(row) if row is not None else None


async def assignment_source(db: AsyncSession, config_id: str) -> dict | None:
    table = blazecore_saved_configs
    stmt = select(table).where(table.c.id == config_id, table.c.archived_at.is_(None)).with_for_update(read=True)
    row = (await db.execute(stmt)).mappings().one_or_none()
    return dict(row) if row is not None else None


async def node_snapshot(db: AsyncSession, node_uuid: str) -> dict | None:
    profile = node_agent_blazecore_profiles
    desired = node_agent_blazecore_desired
    node = node_agent_registrations
    row = (await db.execute(select(profile).join(
        desired, desired.c.node_uuid == profile.c.node_uuid
    ).join(node, node.c.node_uuid == profile.c.node_uuid).where(
        profile.c.node_uuid == node_uuid,
        node.c.status == "approved",
        desired.c.action == "deploy",
        desired.c.runtime_status == "running",
        desired.c.generation == desired.c.applied_generation,
        desired.c.generation == profile.c.generation,
    ))).mappings().one_or_none()
    return dict(row) if row is not None else None


async def save_snapshot(db: AsyncSession, name: str, profile: dict) -> dict:
    identifier = str(uuid4())
    now = datetime.now(UTC)
    summary = profile.get("native_summary") or {"listener_count": 0, "names": [], "ports": []}
    await db.execute(insert(blazecore_saved_configs).values(
        id=identifier, name=name, revision=1,
        encrypted_native_config=profile["encrypted_native_config"],
        encrypted_xhttp_publications=profile["encrypted_xhttp_publications"],
        native_summary=summary, created_at=now, updated_at=now,
    ))
    await db.commit()
    return {"id": identifier, "name": name, "revision": 1,
            "native_summary": summary, "created_at": now, "updated_at": now}


async def _archive(db: AsyncSession, previous: dict) -> None:
    await remember(db, previous["id"], previous["revision"],
                   {"name": previous["name"], "graph": previous["encrypted_native_config"]})


async def rename_saved(db: AsyncSession, config_id: str, revision: int, name: str) -> bool:
    previous = await saved_row(db, config_id)
    if not previous or previous["revision"] != revision:
        return False
    result = await db.execute(update(blazecore_saved_configs).where(
        blazecore_saved_configs.c.archived_at.is_(None),
        blazecore_saved_configs.c.id == config_id,
        blazecore_saved_configs.c.revision == revision,
    ).values(name=name, revision=revision + 1, updated_at=datetime.now(UTC)))
    if result.rowcount != 1:
        await db.rollback()
        return False
    await _archive(db, previous)
    await db.commit()
    return True


async def create_empty_saved(db: AsyncSession, name: str, ciphertext: str, *, commit: bool = True) -> dict:
    identifier = str(uuid4())
    now = datetime.now(UTC)
    summary = {"listener_count": 0, "names": [], "ports": []}
    await db.execute(insert(blazecore_saved_configs).values(
        id=identifier, name=name, revision=1,
        encrypted_native_config=ciphertext, encrypted_xhttp_publications=None,
        native_summary=summary, created_at=now, updated_at=now,
    ))
    if commit:
        await db.commit()
    return {"id": identifier, "name": name, "revision": 1,
            "native_summary": summary, "created_at": now, "updated_at": now}


async def replace_saved_entries(db: AsyncSession, config_id: str, revision: int,
                                ciphertext: str, summary: dict, *, name: str | None = None,
                                binding_changes: list[dict] | None = None, skip_archive: bool = False,
                                renamed: dict | None = None, commit: bool = True) -> bool:
    previous = await saved_row(db, config_id)
    if not previous or previous["revision"] != revision:
        return False
    if not await _replace_saved_revision(db, config_id, revision, ciphertext, summary, name, renamed):
        if commit:
            await db.rollback()
        return False
    if not skip_archive:
        await _archive(db, previous)
    if renamed is not None:
        await _rename_saved_binding_targets(db, config_id, renamed["renamed_bindings"])
    for change in binding_changes or []:
        if not await _apply_saved_binding_change(db, config_id, change):
            await db.rollback()
            return False
    if commit:
        await db.commit()
    return True


async def _replace_saved_revision(db, config_id, revision, ciphertext, summary, name, renamed) -> bool:
    values = {"encrypted_native_config": ciphertext, "native_summary": summary,
              "revision": revision + 1, "updated_at": datetime.now(UTC)}
    if renamed is not None:
        values["encrypted_xhttp_publications"] = renamed["encrypted_xhttp_publications"]
    if name is not None:
        values["name"] = name
    result = await db.execute(update(blazecore_saved_configs).where(
        blazecore_saved_configs.c.archived_at.is_(None),
        blazecore_saved_configs.c.id == config_id,
        blazecore_saved_configs.c.revision == revision,
    ).values(**values))
    return result.rowcount == 1


async def _rename_saved_binding_targets(db, config_id, bindings) -> None:
    for binding in bindings:
        await db.execute(update(blazecore_preset_bindings).where(
            blazecore_preset_bindings.c.config_id == config_id,
            blazecore_preset_bindings.c.block_id == binding["block_id"],
        ).values(target_pointer=binding["target_pointer"], target_identity=binding["target_identity"]))


async def _insert_saved_preset_binding(db, config_id, binding) -> None:
    await db.execute(insert(blazecore_preset_bindings).values(
        config_id=config_id, block_id=binding["block_id"], pinned_revision=binding["pinned_revision"],
        insertion_mode=binding["insertion_mode"], target_pointer=binding["target_pointer"],
        target_identity=binding["target_identity"], created_at=datetime.now(UTC),
    ))


async def _apply_saved_binding_change(db, config_id, change) -> bool:
    block_id = change["block_id"]
    if change["operation"] == "preset_binding_detach":
        removed = await db.execute(delete(blazecore_preset_bindings).where(
            blazecore_preset_bindings.c.config_id == config_id,
            blazecore_preset_bindings.c.block_id == block_id,
        ))
        return removed.rowcount == 1
    if change["operation"] == "preset_binding_attach":
        await _insert_saved_preset_binding(db, config_id, change)
        return True
    raise ValueError("Unsupported preset binding Draft operation")


async def validate_native_document(
    db: AsyncSession, row: dict, entries: list[dict], *,
    retained_bindings: list[dict] | None = None, document_v1: bool = False,
) -> dict:
    """Validate the complete graph against bindings retained by this Draft."""
    from app.blazecore_native_gate.adapters.document import validate_document_entries, validate_native_entries
    from app.blazecore_xhttp.adapters import decode_xhttp_publications, validate_xhttp_publications

    attached = retained_bindings if retained_bindings is not None else await list_preset_bindings(db, row["id"])
    if attached:
        _preserve_binding_targets(row, entries, attached, document_v1)
    validate = validate_document_entries if document_v1 else validate_native_entries
    names = validate(entries, {})
    publications = decode_xhttp_publications(row["encrypted_xhttp_publications"])
    validate_xhttp_publications(entries, publications)
    return _native_document_summary(entries, names)


def _preserve_binding_targets(row: dict, entries: list[dict], attached: list[dict], document_v1: bool) -> None:
    from app.blazecore_native_gate.adapters.document import decode_native_entries
    from app.composable_presets.domain import CompositionError
    from app.core_configs_catalog.adapters.document import modern_entries
    from app.core_configs_catalog.adapters.preset_overlays import assert_preserved_binding_targets

    decode = modern_entries if document_v1 else decode_native_entries
    previous = decode(row["encrypted_native_config"])
    try:
        assert_preserved_binding_targets(previous, entries, attached)
    except CompositionError as exc:
        raise SavedConfigurationError("Protected preset target would change; detach its binding before editing") from exc


def _native_document_summary(entries: list[dict], names: list[str]) -> dict:
    return {"listener_count": len(names), "names": names,
            "ports": [int(entry["address"].rsplit(":", 1)[-1])
                      for entry in entries if "name" in entry and "address" in entry],
            "groups": sorted(entry["client_group"] for entry in entries if "client_group" in entry)}


async def write_native_document(
    db: AsyncSession, row: dict, entries: list[dict], *,
    name: str | None = None, binding_changes: list[dict] | None = None,
    retained_bindings: list[dict] | None = None, skip_archive: bool = False, document_v1: bool = False,
    expected_revision: int | None = None, commit: bool = True,
) -> dict:
    """Encode and archive a draft using the existing SQL revision CAS."""
    from app.core_configs_catalog.adapters.document import encode_source
    from app.tls_material.adapters.vault import encrypt_private_key

    revision = row["revision"] if expected_revision is None else expected_revision
    if revision != row["revision"]:
        raise SavedRevisionConflict("Configuration changed; reload editor before saving")
    summary = await validate_native_document(
        db, row, entries, retained_bindings=retained_bindings, document_v1=document_v1,
    )
    blob = encode_source(entries) if document_v1 else encrypt_private_key(json.dumps(
        entries, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False,
    ))
    if not await replace_saved_entries(
        db, row["id"], revision, blob, summary,
        name=name, binding_changes=binding_changes, skip_archive=skip_archive,
        renamed=row if "renamed_bindings" in row else None, commit=commit,
    ):
        raise SavedRevisionConflict("Configuration changed; reload editor before saving")
    return {"id": row["id"], "revision": revision + 1,
            "name": name if name is not None else row["name"], "native_summary": summary}


async def copy_saved(db: AsyncSession, config_id: str, expected_revision: int,
                     name: str) -> dict | None:
    """Copy encrypted document bytes under a source-revision lock, without touching Node."""
    row = (await db.execute(select(blazecore_saved_configs).where(
        blazecore_saved_configs.c.id == config_id,
    ).with_for_update())).mappings().one_or_none()
    if row is None or row["revision"] != expected_revision:
        return None
    identifier = str(uuid4())
    now = datetime.now(UTC)
    await db.execute(insert(blazecore_saved_configs).values(
        id=identifier, name=name, revision=1,
        encrypted_native_config=row["encrypted_native_config"],
        encrypted_xhttp_publications=row["encrypted_xhttp_publications"],
        native_summary=row["native_summary"], created_at=now, updated_at=now,
    ))
    # Preserve references on copy, never resolve or copy secret block material.
    for binding in await list_preset_bindings(db, config_id):
        await _copy_saved_preset_binding(db, identifier, binding, now)
    await db.commit()
    return {"id": identifier, "name": name, "revision": 1,
            "native_summary": row["native_summary"], "created_at": now, "updated_at": now}


async def _copy_saved_preset_binding(db, identifier, binding, now) -> None:
    await db.execute(insert(blazecore_preset_bindings).values(
        config_id=identifier, block_id=binding["block_id"], pinned_revision=binding["pinned_revision"],
        insertion_mode=binding["insertion_mode"], target_pointer=binding["target_pointer"],
        target_identity=binding["target_identity"], created_at=now,
    ))


def legacy_profile_blocks_document_swap(profile) -> bool:
    """A checked v1 replacement must never discard an unarchivable legacy profile."""
    from app.core_configs_catalog.adapters.document import is_document_source

    return profile_blocks_modern_replacement(profile, is_document_source)


async def assignment_targets(db: AsyncSession, *, blocked: list | None = None) -> list[dict]:
    """Approved running targets. The write path rechecks capabilities and revisions under lock."""
    rows = await _assignment_target_rows(db)
    available = []
    for row in rows:
        reason = _assignment_target_block(row)
        target = {"node_uuid": row["node_uuid"], "display_name": row["display_name"],
                  "generation": row["generation"], "profile_revision": row["revision"] or 0}
        if not reason:
            available.append(target)
        elif blocked is not None:
            blocked.append({**target, "reason": reason})
    return available


async def assignment_target(db: AsyncSession, node_uuid: str) -> dict | None:
    """Check one authorized target using the panel's assignment predicates."""
    rows = await _assignment_target_rows(db, node_uuid=node_uuid)
    row = rows.one_or_none()
    if row is None or _assignment_target_block(row):
        return None
    return {"generation": row["generation"], "profile_revision": row["revision"] or 0}


async def _assignment_target_rows(db: AsyncSession, *, node_uuid: str | None = None):
    desired = node_agent_blazecore_desired
    node = node_agent_registrations
    profile = node_agent_blazecore_profiles
    query = (select(
        node.c.node_uuid, node.c.display_name, node.c.capabilities, desired.c.generation,
        desired.c.image, desired.c.config, profile.c.revision, profile.c.status, profile.c.last_error,
        profile.c.generation.label("profile_generation"), profile.c.source_config_id,
        profile.c.source_config_revision, profile.c.encrypted_native_config,
        profile.c.encrypted_xhttp_publications,
    ).select_from(node).join(desired, desired.c.node_uuid == node.c.node_uuid)
        .outerjoin(profile, profile.c.node_uuid == node.c.node_uuid)
        .where(node.c.status == "approved", desired.c.action == "deploy", desired.c.runtime_status == "running",
               desired.c.applied_generation == desired.c.generation)
        .order_by(node.c.display_name, node.c.node_uuid))
    if node_uuid is not None:
        query = query.where(node.c.node_uuid == node_uuid)
    return (await db.execute(query)).mappings()


def supports_document_assignment(capabilities):
    from app.blazecore_control.domain.release import (
        BLAZE_CAPABILITY,
        BLAZE_MANAGEMENT_CAPABILITY,
    )
    from app.blazecore_grants.domain import BLAZE_ACCESS_CAPABILITY
    from app.blazecore_native_gate.adapters.document import BLAZE_DOCUMENT_CAPABILITY, BLAZE_NATIVE_CAPABILITY
    from app.blazecore_profile.domain import BLAZE_PROFILE_CAPABILITY, BLAZE_SWAP_CAPABILITY

    required = {
        BLAZE_PROFILE_CAPABILITY, BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY,
        BLAZE_NATIVE_CAPABILITY, BLAZE_DOCUMENT_CAPABILITY, BLAZE_SWAP_CAPABILITY,
    }
    return required <= set(capabilities or [])


def _assignment_target_block(row):
    from app.blazecore_control.domain.release import valid_managed_config

    return assignment_block_reason(
        last_error=row["last_error"],
        profile_generation=row["profile_generation"], generation=row["generation"], profile_status=row["status"],
        has_legacy_profile=lambda: legacy_profile_blocks_document_swap(row),
        supports_native_editor=lambda: supports_document_assignment(row["capabilities"]),
        supports_runtime=lambda: valid_managed_config(row["image"], row["config"]),
    )


async def list_assignments(db: AsyncSession, config_id: str, *, document_v1: bool = False) -> list[dict]:
    profile = node_agent_blazecore_profiles
    registrations = node_agent_registrations
    fields = [profile.c.node_uuid, registrations.c.display_name, profile.c.source_config_revision,
              profile.c.revision.label("profile_revision"), profile.c.applied_revision, profile.c.status]
    if document_v1:
        fields.extend((profile.c.generation, profile.c.last_error, profile.c.native_generation))
    rows = (await db.execute(select(*fields).join(registrations, registrations.c.node_uuid == profile.c.node_uuid).where(
        profile.c.source_config_id == config_id,
    ).order_by(registrations.c.display_name, profile.c.node_uuid))).mappings().all()
    return [dict(row) for row in rows]


async def _has_assignment(db: AsyncSession, config_id: str) -> bool:
    native = select(node_agent_blazecore_profiles.c.node_uuid).where(
        node_agent_blazecore_profiles.c.source_config_id == config_id,
    )
    portable = select(node_xray_document_sources.c.node_uuid).where(node_xray_document_sources.c.config_id == config_id)
    return bool(await db.scalar(select(native.exists() | portable.exists())))


async def delete_unassigned(db: AsyncSession, config_id: str, expected_revision: int) -> str:
    """Serialize deletion with edits and assignments, including SQLite without row locks."""
    await begin_immediate_if_sqlite(db)
    saved = blazecore_saved_configs
    current = (saved.c.id == config_id, saved.c.revision == expected_revision, saved.c.archived_at.is_(None))
    if await db.scalar(select(saved.c.id).where(*current).with_for_update()) is None:
        await db.rollback()
        return "changed"
    if await _has_assignment(db, config_id):
        await db.rollback()
        return "assigned"
    removed = await db.execute(delete(saved).where(*current))
    if removed.rowcount != 1:
        await db.rollback()
        return "changed"
    await stage_sqlite_cascade(db, blaze_ids=[config_id])
    await db.execute(delete(blazecore_preset_bindings).where(blazecore_preset_bindings.c.config_id == config_id))
    await db.commit()
    return "deleted"


async def list_preset_bindings(db: AsyncSession, config_id: str) -> list[dict]:
    bindings = blazecore_preset_bindings
    blocks = composable_preset_blocks
    rows = (await db.execute(select(
        bindings.c.block_id, bindings.c.pinned_revision, bindings.c.created_at,
        bindings.c.insertion_mode, bindings.c.target_pointer, bindings.c.target_identity,
        blocks.c.name.label("block_name"), blocks.c.kind.label("block_kind"),
        blocks.c.engine.label("block_engine"), blocks.c.revision.label("block_revision"),
    ).join(blocks, blocks.c.id == bindings.c.block_id).where(
        bindings.c.config_id == config_id,
    ).order_by(bindings.c.created_at, bindings.c.block_id))).mappings().all()
    return [dict(row) for row in rows]


async def insert_preset_binding(db: AsyncSession, *, config_id: str,
                                expected_revision: int, block_id: str,
                                pinned_revision: int | None, insertion_mode: str = "append",
                                target_pointer: str | None = None,
                                target_identity: str | None = None) -> bool:
    result = await db.execute(update(blazecore_saved_configs).where(
        blazecore_saved_configs.c.archived_at.is_(None),
        blazecore_saved_configs.c.id == config_id,
        blazecore_saved_configs.c.revision == expected_revision,
    ).values(revision=expected_revision + 1, updated_at=datetime.now(UTC)))
    if result.rowcount != 1:
        await db.rollback()
        return False
    await db.execute(insert(blazecore_preset_bindings).values(
        config_id=config_id, block_id=block_id, pinned_revision=pinned_revision,
        insertion_mode=insertion_mode, target_pointer=target_pointer,
        target_identity=target_identity, created_at=datetime.now(UTC),
    ))
    await db.commit()
    return True


async def remove_preset_binding(db: AsyncSession, *, config_id: str,
                                expected_revision: int, block_id: str) -> bool:
    row = (await db.execute(select(blazecore_preset_bindings.c.block_id).where(
        blazecore_preset_bindings.c.config_id == config_id,
        blazecore_preset_bindings.c.block_id == block_id,
    ))).first()
    if row is None:
        return False
    result = await db.execute(update(blazecore_saved_configs).where(
        blazecore_saved_configs.c.archived_at.is_(None),
        blazecore_saved_configs.c.id == config_id,
        blazecore_saved_configs.c.revision == expected_revision,
    ).values(revision=expected_revision + 1, updated_at=datetime.now(UTC)))
    if result.rowcount != 1:
        await db.rollback()
        return False
    await db.execute(delete(blazecore_preset_bindings).where(
        blazecore_preset_bindings.c.config_id == config_id,
        blazecore_preset_bindings.c.block_id == block_id,
    ))
    await db.commit()
    return True


async def cores_using_blocks(db: AsyncSession, block_ids: set[str]) -> list[dict]:
    if not block_ids:
        return []
    bind = blazecore_preset_bindings
    cores = blazecore_saved_configs
    rows = (await db.execute(select(
        cores.c.id, cores.c.name, cores.c.revision,
        bind.c.block_id, bind.c.pinned_revision,
    ).join(bind, bind.c.config_id == cores.c.id).where(
        bind.c.block_id.in_(block_ids),
    ).order_by(cores.c.name, bind.c.block_id))).mappings().all()
    return [dict(row) for row in rows]
