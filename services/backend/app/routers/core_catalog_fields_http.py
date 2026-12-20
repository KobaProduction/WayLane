"""Compose scoped native JSON v1 operations for the saved-config HTTP boundary."""

from functools import partial

from sqlalchemy.ext.asyncio import AsyncSession

from app.core_catalog_fields.adapters import SqlFieldStore
from app.core_catalog_fields.application import edit_field
from app.core_catalog_fields.domain import FieldChange, FieldConflict
from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.adapters.document import modern_entries
from app.core_configs_catalog.domain import (
    SavedConfigurationError,
    anti_dpi,
    append_native_operator_entries,
    change_native_group_policy,
    remove_native_operator_entry,
    replace_native_operator_entry,
)
from app.core_configs_catalog.domain.editor_controls import editor_controls
from app.core_configs_catalog.domain.egress import (
    append_native_egress_path,
    change_native_egress_hop_endpoint,
    create_native_egress_group,
    insert_native_egress_hop,
    patch_native_egress_hop,
    remove_native_egress_hop,
    remove_native_egress_path,
    reorder_native_egress_hop,
)
from app.core_configs_catalog.domain.reality import change_reality_listener, native_reality_entry
from app.core_configs_catalog.domain.wireguard import (
    change_wg_peer,
    new_wg_listener,
    remove_wg_peer,
    update_wg_listener,
)


async def _edit_modern_field(
    db: AsyncSession,
    config_id: str,
    revision: int,
    change: FieldChange,
    *,
    stale_message: str = "Configuration changed or does not exist",
    keep_unchanged: bool = False,
) -> dict:
    store = SqlFieldStore(db, modern_entries, partial(repository.write_native_document, document_v1=True))
    try:
        return await edit_field(
            store, config_id, revision, change, stale_message=stale_message, keep_unchanged=keep_unchanged,
        )
    except FieldConflict as exc:
        raise SavedConfigurationError(str(exc)) from exc


async def modify_saved_anti_dpi(db: AsyncSession, config_id: str, revision: int,
                                operation: str, **fields) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(_apply_anti_dpi_form, operation=operation, fields=fields),
        stale_message="Saved BlazeCore configuration changed or does not exist", keep_unchanged=True,
    )


def _apply_anti_dpi_form(entries: list[dict], *, operation: str, fields: dict) -> list[dict]:
    edits = {
        "create_profile": anti_dpi.upsert_profile,
        "replace_profile": anti_dpi.upsert_profile,
        "remove_profile": anti_dpi.remove_profile,
        "create_direct": anti_dpi.create_direct_outbound,
        "update_direct": anti_dpi.update_direct_outbound,
        "set_automatic": anti_dpi.configure_automatic,
    }
    if operation not in edits:
        raise ValueError("Unsupported Anti-DPI operation")
    if operation == "replace_profile":
        fields["replace"] = True
    return edits[operation](entries, **fields)


async def append_saved_native_entries(db: AsyncSession, config_id: str,
                                      revision: int, additions: list[dict]) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(append_native_operator_entries, additions=additions),
        stale_message="Saved configuration changed or does not exist",
    )


async def update_saved_native_group_policy(db: AsyncSession, config_id: str,
                                           revision: int, name: str,
                                           strategy: str, default: str | None) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(change_native_group_policy, name=name, strategy=strategy, default=default),
        stale_message="Saved configuration changed or does not exist",
    )


async def remove_saved_native_entry(db: AsyncSession, config_id: str,
                                    revision: int, kind: str, name: str) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(remove_native_operator_entry, kind=kind, name=name),
        stale_message="Saved BlazeCore configuration changed or does not exist",
    )


async def replace_saved_native_entry(db: AsyncSession, config_id: str,
                                     revision: int, kind: str, name: str,
                                     replacement: dict) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(replace_native_operator_entry, kind=kind, name=name, replacement=replacement),
        stale_message="Saved configuration changed or does not exist",
    )


async def add_saved_wireguard_listener(
    db: AsyncSession, config_id: str, revision: int, **fields,
) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, lambda entries: [*entries, new_wg_listener(**fields)],
    )


async def patch_saved_wireguard_listener(
    db: AsyncSession, config_id: str, revision: int, name: str, **fields,
) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(update_wg_listener, name=name, **fields),
    )


async def add_saved_reality_listener(db: AsyncSession, config_id: str,
                                    revision: int, **fields) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, lambda entries: [*entries, native_reality_entry(**fields)],
    )


async def patch_saved_reality_listener(db: AsyncSession, config_id: str,
                                      revision: int, name: str,
                                      bind_host: str, port: int, *, managed_users: bool = False) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(change_reality_listener, name=name, bind_host=bind_host, port=port,
                                         managed_users=managed_users),
    )


async def save_saved_wireguard_peer(db: AsyncSession, config_id: str, revision: int,
                                   name: str, *, index: int | None, allowed_ip: str,
                                   public_key: str | None = None,
                                   pre_shared_key: str | None = None,
                                   clear_pre_shared_key: bool = False) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(
            change_wg_peer, name=name, index=index, allowed_ip=allowed_ip, public_key=public_key,
            pre_shared_key=pre_shared_key, clear_pre_shared_key=clear_pre_shared_key,
        ),
        stale_message="Saved configuration changed or does not exist",
    )


async def delete_saved_wireguard_peer(db: AsyncSession, config_id: str, revision: int,
                                     name: str, index: int) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(remove_wg_peer, name=name, index=index),
        stale_message="Saved configuration changed or does not exist",
    )


async def add_saved_native_egress(db: AsyncSession, config_id: str, revision: int,
                                  *, name: str, path_name: str, hops: list[dict]) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(create_native_egress_group, name=name, path_name=path_name, hops=hops),
        stale_message="Saved configuration changed or does not exist",
    )


async def add_saved_native_egress_path(db: AsyncSession, config_id: str, revision: int,
                                       *, group_name: str, path_name: str,
                                       hops: list[dict]) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(append_native_egress_path, group_name=group_name, path_name=path_name, hops=hops),
        stale_message="Saved configuration changed or does not exist",
    )


async def delete_saved_native_egress_path(db: AsyncSession, config_id: str,
                                          revision: int, *, group_name: str,
                                          path_name: str) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(remove_native_egress_path, group_name=group_name, path_name=path_name),
        stale_message="Saved configuration changed or does not exist",
    )


async def patch_saved_native_egress_endpoint(
    db: AsyncSession, config_id: str, revision: int, *, group_name: str,
    path_name: str, hop_index: int, endpoint: str,
) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(
            change_native_egress_hop_endpoint, group_name=group_name, path_name=path_name,
            hop_index=hop_index, endpoint=endpoint,
        ),
        stale_message="Saved configuration changed or does not exist",
    )


async def patch_saved_native_egress_hop(
    db: AsyncSession, config_id: str, revision: int, *, group_name: str,
    path_name: str, hop_index: int, changes: dict,
) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(
            patch_native_egress_hop, group_name=group_name, path_name=path_name, hop_index=hop_index, changes=changes,
        ),
        stale_message="Saved configuration changed or does not exist",
    )


async def insert_saved_native_egress_hop(
    db: AsyncSession, config_id: str, revision: int, *, group_name: str,
    path_name: str, position: int, hop: dict,
) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(
            insert_native_egress_hop, group_name=group_name, path_name=path_name, position=position, hop=hop,
        ),
        stale_message="Saved configuration changed or does not exist",
    )


async def reorder_saved_native_egress_hop(
    db: AsyncSession, config_id: str, revision: int, *, group_name: str,
    path_name: str, from_index: int, to_index: int,
) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(
            reorder_native_egress_hop, group_name=group_name, path_name=path_name,
            from_index=from_index, to_index=to_index,
        ),
        stale_message="Saved configuration changed or does not exist",
    )


async def remove_saved_native_egress_hop(
    db: AsyncSession, config_id: str, revision: int, *, group_name: str,
    path_name: str, hop_index: int,
) -> dict:
    return await _edit_modern_field(
        db, config_id, revision, partial(remove_native_egress_hop, group_name=group_name, path_name=path_name, hop_index=hop_index),
        stale_message="Saved configuration changed or does not exist",
    )


async def list_editor_controls(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration does not exist")
    return {"revision": row["revision"], "controls": editor_controls(modern_entries(row["encrypted_native_config"]))}
