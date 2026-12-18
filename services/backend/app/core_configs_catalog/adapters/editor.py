"""Save and apply named BlazeCore documents without exposing their credentials."""

from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_apply.domain import InvalidAssignment, RevisionKey
from app.blazecore_native_gate import adapters as native_profiles
from app.blazecore_native_gate.adapters.document import decode_native_entries
from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.adapters.document import encode_source, modern_entries
from app.core_configs_catalog.adapters.native_json_view import protected_document_v1
from app.core_configs_catalog.domain import (
    SavedConfigurationError,
    anti_dpi,
    configuration_name,
    dependency_index,
    linked_native_route,
    local_proxy_entry,
    managed_xhttp_entry,
    public_native_routes,
    update_local_proxy_entry,
    update_managed_xhttp_entry,
)
from app.core_configs_catalog.domain.dns import public_dns_scopes, public_listener_dns
from app.core_configs_catalog.domain.routing_rules import public_native_rule_summaries
from app.tls_material.adapters.vault import encrypt_private_key


async def apply_saved_configuration(
    db: AsyncSession, node_uuid: str, config_id: str, *,
    expected_generation: int, expected_profile_revision: int,
    expected_config_revision: int, operation_id: str | None = None,
) -> dict:
    from app.core_configs_catalog.adapters import apply_plan

    try:
        return await apply_plan.assign(db, node_uuid, config_id, expected_generation, expected_profile_revision,
                                       expected_config_revision, operation_id,
                                       modern_entries=modern_entries, write_profile=native_profiles.set_native_editor)
    except InvalidAssignment as exc:
        raise SavedConfigurationError(str(exc)) from exc


async def confirm_saved_assignment(
    db: AsyncSession, key: RevisionKey, operation: str | None, *, confirm_disruption: bool,
) -> dict:
    from app.core_configs_catalog.adapters import apply_plan

    if operation is not None:
        previous = await apply_plan.before_assignment(db, key, operation, confirm_disruption)
        if previous:
            return previous
    return await apply_saved_configuration(
        db, key.node, key.config_id, expected_generation=key.generation, expected_profile_revision=key.profile_revision,
        expected_config_revision=key.config_revision, operation_id=operation,
    )


async def create_saved_configuration(db: AsyncSession, name: str, *, document_v1: bool = False) -> dict:
    """Keep legacy callers compatible; opt-in drafts use the canonical editor codec."""
    source = encode_source([]) if document_v1 else encrypt_private_key("[]")
    return await repository.create_empty_saved(db, configuration_name(name), source)


async def list_saved_protected_json(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration does not exist")
    entries = modern_entries(row["encrypted_native_config"])
    return {"id": row["id"], "revision": row["revision"], "mode": "protected-json",
            "document": protected_document_v1(entries, config_id, row["revision"])}


async def restore_editor_snapshot(db: AsyncSession, row: dict, archived: dict) -> dict:
    modern_entries(row["encrypted_native_config"])
    entries = modern_entries(archived["graph"])
    return await repository.write_native_document(db, row, entries, name=configuration_name(archived["name"]), document_v1=True)


async def add_local_proxy(db: AsyncSession, config_id: str, revision: int,
                          name: str, kind: str, port: int, username: str, password: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Configuration changed or does not exist")
    entries = decode_native_entries(row["encrypted_native_config"])
    entries.append(local_proxy_entry(name, kind, port, username, password))
    return await repository.write_native_document(db, row, entries)


async def update_local_proxy(db: AsyncSession, config_id: str, revision: int,
                             entry_name: str, username: str | None,
                             password: str | None, port: int | None = None) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Configuration changed or does not exist")
    entries = decode_native_entries(row["encrypted_native_config"])
    try:
        changed = update_local_proxy_entry(
            entries, name=entry_name, username=username, password=password, port=port,
        )
    except ValueError as exc:
        if "not found" in str(exc):
            raise SavedConfigurationError(str(exc)) from exc
        raise
    return await repository.write_native_document(db, row, changed)


async def add_managed_xhttp(db: AsyncSession, config_id: str, revision: int,
                            name: str, bind_host: str, port: int, path: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Configuration changed or does not exist")
    entries = decode_native_entries(row["encrypted_native_config"])
    entries.append(managed_xhttp_entry(name, bind_host, port, path))
    return await repository.write_native_document(db, row, entries)


async def update_managed_xhttp(db: AsyncSession, config_id: str, revision: int,
                               entry_name: str, bind_host: str, port: int,
                               path: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Configuration changed or does not exist")
    entries = decode_native_entries(row["encrypted_native_config"])
    try:
        changed = update_managed_xhttp_entry(
            entries, name=entry_name, bind_host=bind_host, port=port, path=path,
        )
    except ValueError as exc:
        if "not found" in str(exc):
            raise SavedConfigurationError(str(exc)) from exc
        raise
    return await repository.write_native_document(db, row, changed)


async def list_saved_anti_dpi(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration does not exist")
    entries = modern_entries(row["encrypted_native_config"])
    return {"revision": row["revision"], **anti_dpi.public_overview(entries)}


async def list_saved_native_routes(db: AsyncSession, config_id: str, *, document_v1: bool = False) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration was not found")
    decode = modern_entries if document_v1 else decode_native_entries
    entries = decode(row["encrypted_native_config"])
    topology = public_native_routes(entries)
    dependencies = dependency_index(entries, await repository.list_preset_bindings(db, config_id), [])
    if dependencies:
        topology["dependencies"] = dependencies
    return {"id": row["id"], "revision": row["revision"], **topology}


async def list_saved_native_rule_summaries(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration was not found")
    entries = modern_entries(row["encrypted_native_config"])
    return {"id": row["id"], "revision": row["revision"], "listeners": public_native_rule_summaries(entries)}


async def list_saved_listener_dns(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration was not found")
    entries = modern_entries(row["encrypted_native_config"])
    return {"id": row["id"], "revision": row["revision"], "listeners": public_listener_dns(entries), "scopes": public_dns_scopes(entries)}


async def update_saved_native_route(db: AsyncSession, config_id: str, revision: int,
                                    inbound_name: str, mode: str,
                                    group_name: str | None) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Configuration changed or does not exist")
    entries = decode_native_entries(row["encrypted_native_config"])
    changed = linked_native_route(entries, inbound_name, mode, group_name)
    return await repository.write_native_document(db, row, changed)
