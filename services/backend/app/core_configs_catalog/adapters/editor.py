"""Save and apply named BlazeCore documents without exposing their credentials."""

from collections.abc import Callable

from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_apply.domain import InvalidAssignment, RevisionKey
from app.blazecore_native_gate import adapters as native_profiles
from app.blazecore_native_gate.adapters.document import decode_native_entries
from app.blazecore_xhttp.adapters import decode_xhttp_publications
from app.core_catalog_fields.domain.codec import source_record
from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.adapters.document import encode_source, modern_entries as _modern_entries
from app.core_configs_catalog.adapters.native_json_view import apply_document_v1, protected_document_v1
from app.core_configs_catalog.domain import (
    SavedConfigurationError,
    anti_dpi,
    append_native_operator_entries,
    change_native_group_policy,
    configuration_name,
    dependency_index,
    linked_native_route,
    local_proxy_entry,
    managed_xhttp_entry,
    public_local_proxies,
    public_managed_xhttp,
    public_native_routes,
    remove_native_operator_entry,
    replace_native_operator_entry,
    update_local_proxy_entry,
    update_managed_xhttp_entry,
)
from app.core_configs_catalog.domain.dns import (
    edit_dns_scope,
    public_dns_scopes,
    public_listener_dns,
    update_listener_dns,
)
from app.core_configs_catalog.domain.egress import (
    append_native_egress_path,
    create_native_egress_group,
    insert_native_egress_hop,
    patch_native_egress_hop,
    remove_native_egress_hop,
    remove_native_egress_path,
    reorder_native_egress_hop,
)
from app.core_configs_catalog.domain.endpoints import edit_endpoint, endpoint_list
from app.core_configs_catalog.domain.preset_targets import (
    public_native_preset_targets,
    public_native_tls_listener_targets,
)
from app.core_configs_catalog.domain.reality import (
    change_reality_listener,
    native_reality_entry,
    public_reality_listeners,
)
from app.core_configs_catalog.domain.routing_rules import change_native_routing_rule, public_native_rule_summaries
from app.core_configs_catalog.domain.wireguard import (
    change_wg_peer,
    new_wg_listener,
    public_wg_listeners,
    public_wg_peers,
    remove_wg_peer,
    update_wg_listener,
)
from app.tls_material.adapters.pems import validate_certificate_pair
from app.tls_material.adapters.vault import encrypt_private_key

_validate_native_document = repository.validate_native_document
_write_native_document = repository.write_native_document


async def apply_saved_configuration(
    db: AsyncSession, node_uuid: str, config_id: str, *,
    expected_generation: int, expected_profile_revision: int,
    expected_config_revision: int, operation_id: str | None = None,
) -> dict:
    from app.core_configs_catalog.adapters import apply_plan

    try:
        return await apply_plan.assign(db, node_uuid, config_id, expected_generation, expected_profile_revision,
                                       expected_config_revision, operation_id,
                                       modern_entries=_modern_entries, write_profile=native_profiles.set_native_editor)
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


async def list_local_proxy_editor(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration was not found")
    entries = decode_native_entries(row["encrypted_native_config"])
    return {"id": row["id"], "name": row["name"], "revision": row["revision"],
            "items": public_local_proxies(entries)}


async def list_saved_protected_json(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    return {"id": row["id"], "revision": row["revision"], "mode": "protected-json",
            "document": protected_document_v1(entries, config_id, row["revision"])}


def _apply_editor_inbound_changes(entries: list[dict], changes: list[dict]) -> list[dict]:
    """Apply typed listener edits without persisting an intermediate graph."""
    for change in changes:
        operation = change["operation"]
        fields = {key: value for key, value in change.items() if key != "operation"}
        if operation in ("hysteria2_create", "hysteria2_update"):
            from app.core_configs_catalog.domain.quic import edit_hysteria

            entries = edit_hysteria(entries, change, validate_certificate=validate_certificate_pair)
        elif operation in (
            "wireguard_create", "wireguard_update", "wireguard_peer_create", "wireguard_peer_update",
            "wireguard_peer_remove",
        ):
            entries = _apply_wireguard_change(entries, operation, fields)
        elif operation in ("reality_create", "reality_update"):
            entries = _apply_reality_change(entries, operation, fields)
        else:
            entries = _apply_proxy_change(entries, operation, fields)
    return entries


def _apply_wireguard_change(entries: list[dict], operation: str, fields: dict) -> list[dict]:
    if operation == "wireguard_create":
        return [*entries, new_wg_listener(**fields)]
    if operation == "wireguard_update":
        name = fields.pop("name")
        return update_wg_listener(entries, name=name, **fields)
    if operation == "wireguard_peer_create":
        return change_wg_peer(
            entries, name=fields["name"], index=None, allowed_ip=fields["allowed_ip"],
            public_key=fields["public_key"], pre_shared_key=fields.get("pre_shared_key"),
        )
    if operation == "wireguard_peer_update":
        return change_wg_peer(
            entries, name=fields["name"], index=fields["index"], allowed_ip=fields["allowed_ip"],
            pre_shared_key=fields.get("pre_shared_key"), clear_pre_shared_key=fields.get("clear_pre_shared_key", False),
        )
    if operation == "wireguard_peer_remove":
        return remove_wg_peer(entries, name=fields["name"], index=fields["index"])
    raise ValueError("Unsupported typed inbound editor operation")


def _apply_reality_change(entries: list[dict], operation: str, fields: dict) -> list[dict]:
    if operation == "reality_create":
        fields["vless_user_id"] = str(fields["vless_user_id"])
        return [*entries, native_reality_entry(**fields)]
    if operation == "reality_update":
        return change_reality_listener(
            entries, name=fields["name"], bind_host=fields["bind_host"], port=fields["port"],
        )
    raise ValueError("Unsupported typed inbound editor operation")


def _apply_proxy_change(entries: list[dict], operation: str, fields: dict) -> list[dict]:
    if operation == "local_proxy_create":
        return [*entries, local_proxy_entry(
            fields["name"], fields["kind"], fields["port"], fields["username"], fields["password"],
        )]
    if operation == "local_proxy_update":
        return update_local_proxy_entry(
            entries, name=fields["name"], username=fields.get("username"),
            password=fields.get("password"), port=fields.get("port"),
        )
    if operation == "xhttp_create":
        return [*entries, managed_xhttp_entry(fields["name"], fields["bind_host"], fields["port"], fields["path"])]
    if operation == "xhttp_update":
        return update_managed_xhttp_entry(
            entries, name=fields["name"], bind_host=fields["bind_host"], port=fields["port"], path=fields["path"],
        )
    raise ValueError("Unsupported typed inbound editor operation")


def _edit_egress_path(entries: list[dict], change: dict) -> list[dict]:
    operation = change["operation"]
    if operation not in {"egress_path_create", "egress_hop_insert", "egress_hop_patch", "egress_hop_reorder", "egress_hop_remove"}:
        raise ValueError("Unsupported typed egress editor operation")
    scope = {"group_name": change["group_name"], "path_name": change["path_name"]}
    if operation == "egress_path_create":
        return append_native_egress_path(entries, **scope, hops=change["hops"])
    if operation == "egress_hop_insert":
        return insert_native_egress_hop(entries, **scope, position=change["position"], hop=change["hop"])
    if operation == "egress_hop_patch":
        return patch_native_egress_hop(entries, **scope, hop_index=change["hop_index"], changes=change["changes"])
    if operation == "egress_hop_reorder":
        return reorder_native_egress_hop(entries, **scope, from_index=change["from_index"], to_index=change["to_index"])
    return remove_native_egress_hop(entries, **scope, hop_index=change["hop_index"])


def _apply_editor_egress_changes(entries: list[dict], changes: list[dict]) -> tuple[list[dict], list[dict]]:
    """New groups precede paths and hops; removals wait for a default-policy change."""
    removals = [change for change in changes if change["operation"] == "egress_path_remove"]
    creations = [change for change in changes if change["operation"] == "egress_path_create"]
    if _egress_path_keys(removals) & _egress_path_keys(creations):
        raise ValueError("An egress path cannot be removed and recreated in one document save")
    for change in changes:
        if change["operation"] == "egress_group_create":
            entries = create_native_egress_group(
                entries, name=change["name"], path_name=change["path_name"], hops=change["hops"],
            )
    for change in changes:
        if change["operation"] not in {"egress_group_create", "egress_path_remove"}:
            entries = _edit_egress_path(entries, change)
    return entries, removals


def _egress_path_keys(changes: list[dict]) -> set[tuple[str, str]]:
    return {(change["group_name"], change["path_name"]) for change in changes}


def _apply_anti_dpi_binding_change(entries: list[dict], change: dict) -> list[dict]:
    op = change["operation"]
    if op == "anti_dpi_direct_create":
        return anti_dpi.create_direct_outbound(entries, name=change["name"], binding=change["binding"])
    if op == "anti_dpi_direct_update":
        return anti_dpi.update_direct_outbound(entries, name=change["name"], binding=change["binding"])
    if op == "anti_dpi_automatic_set":
        return anti_dpi.configure_automatic(
            entries, inbound=change["inbound"], target=change["target"], profiles=change["profiles"],
            transport=change["transport"], fallback=change.get("fallback"),
        )
    if op == "anti_dpi_automatic_remove":
        return anti_dpi.configure_automatic(entries, inbound=change["inbound"], target="", profiles=[], clear=True)
    raise ValueError("Unsupported typed Anti-DPI editor operation")


def _apply_editor_anti_dpi_changes(entries: list[dict], changes: list[dict]) -> list[dict]:
    """Install profiles, then bindings, then mutate or remove existing profiles."""
    profile_operations = {"anti_dpi_profile_create", "anti_dpi_profile_update", "anti_dpi_profile_remove"}
    for change in changes:
        if change["operation"] == "anti_dpi_profile_create":
            entries = anti_dpi.upsert_profile(
                entries, name=change["name"], strategy=change["strategy"], options=change["options"],
            )
    for change in changes:
        if change["operation"] not in profile_operations:
            entries = _apply_anti_dpi_binding_change(entries, change)
    for change in changes:
        if change["operation"] == "anti_dpi_profile_update":
            entries = anti_dpi.upsert_profile(
                entries, name=change["name"], strategy=change["strategy"], options=change["options"], replace=True,
            )
        elif change["operation"] == "anti_dpi_profile_remove":
            entries = anti_dpi.remove_profile(entries, change["name"])
    return entries


def _apply_editor_entry_updates(entries: list[dict], changes: list[dict], reload_grace_edit) -> list[dict]:
    for change in changes:
        op = change["operation"]
        if op.startswith("policy_"):
            from app.core_configs_catalog.domain.policies import edit_policy

            entries = edit_policy(entries, change, source_record_from_entries=source_record)
        elif op == "reload_grace":
            if reload_grace_edit is None:
                raise ValueError("Modern editor controls are unavailable")
            entries = reload_grace_edit(entries, change)
        elif op in ("path_set", "path_remove"):
            from app.core_configs_catalog.domain.paths import edit_path

            entries = edit_path(entries, change)
        else:
            entries = _apply_editor_native_entry_update(entries, change)
    return entries


def _apply_editor_native_entry_update(entries: list[dict], change: dict) -> list[dict]:
    op = change["operation"]
    if op == "endpoint_edit":
        return edit_endpoint(entries, change, validate_certificate=validate_certificate_pair)
    if op == "native_entries_append":
        return append_native_operator_entries(entries, change["entries"])
    if op == "native_entry_replace":
        return replace_native_operator_entry(entries, kind=change["kind"], name=change["name"], replacement=change["entry"])
    return entries  # Removals have a separate dependency-ordered phase.


def _once_per_save(seen: set, name, message: str) -> None:
    if name in seen:
        raise ValueError(message)
    seen.add(name)


def _apply_editor_dns_changes(entries: list[dict], changes: list[dict]) -> list[dict]:
    seen: set[str] = set()
    for change in changes:
        name, op = change["name"], change["operation"]
        if op.startswith("scope_dns_"):
            entries = edit_dns_scope(entries, change)
            continue
        _once_per_save(seen, name, "A listener DNS mapping may be edited only once per document save")
        servers = change["servers"] if op == "listener_dns_set" else None
        entries = update_listener_dns(entries, name, servers)
    return entries


def _apply_editor_group_policies(entries: list[dict], changes: list[dict]) -> list[dict]:
    seen: set[str] = set()
    for change in changes:
        group = change["name"]
        _once_per_save(seen, group, "A client group may be edited only once per document save")
        probe = ({key: change.get(key) for key in ("url", "interval", "timeout", "tolerance", "lazy")}
                 if change["strategy"] == "url-test" else None)
        entries = change_native_group_policy(entries, group, change["strategy"], change.get("default"), probe)
    return entries


def _apply_editor_route_changes(entries: list[dict], links: list[dict], rules: list[dict]) -> list[dict]:
    seen: set[str] = set()
    for change in links:
        name = change["name"]
        _once_per_save(seen, name, "An inbound route may be edited only once per document save")
        entries = linked_native_route(entries, name, change["mode"], change.get("group_name"))
    # Typed conditions apply after the simple fallback is rebound.
    for change in rules:
        entries = change_native_routing_rule(entries, **change)
    return entries


def _apply_editor_entry_removals(entries: list[dict], changes: list[dict]) -> list[dict]:
    seen: set[tuple[str, str]] = set()
    for change in changes:
        if change["operation"] == "native_entry_remove":
            target = (change["kind"], change["name"])
            _once_per_save(seen, target, "A native entry may be removed only once per document save")
            entries = remove_native_operator_entry(entries, kind=target[0], name=target[1])
    return entries


def _apply_editor_document_changes(
    original: list[dict], config_id: str, revision: int, *,
    inbound_changes: list[dict] | None = None,
    egress_changes: list[dict] | None = None,
    anti_dpi_changes: list[dict] | None = None,
    routing_links: list[dict] | None = None,
    group_policies: list[dict] | None = None,
    dns_changes: list[dict] | None = None,
    rule_changes: list[dict] | None = None,
    entry_changes: list[dict] | None = None,
    protected_document: dict | None = None,
    reload_grace_edit: Callable[[list[dict], dict], list[dict]] | None = None,
) -> list[dict]:
    updated = _apply_editor_inbound_changes(original, inbound_changes or [])
    updated = _apply_editor_entry_updates(updated, entry_changes or [], reload_grace_edit)
    updated, removals = _apply_editor_egress_changes(updated, egress_changes or [])
    updated = _apply_editor_anti_dpi_changes(updated, anti_dpi_changes or [])
    updated = _apply_editor_dns_changes(updated, dns_changes or [])
    updated = _apply_editor_group_policies(updated, group_policies or [])
    for change in removals:
        updated = remove_native_egress_path(updated, group_name=change["group_name"], path_name=change["path_name"])
    updated = _apply_editor_route_changes(updated, routing_links or [], rule_changes or [])
    updated = _apply_editor_entry_removals(updated, entry_changes or [])
    if protected_document is not None:
        updated = apply_document_v1(updated, protected_document, config_id, revision)
    return updated


async def restore_editor_snapshot(db: AsyncSession, row: dict, archived: dict) -> dict:
    _modern_entries(row["encrypted_native_config"])
    entries = _modern_entries(archived["graph"])
    return await _write_native_document(db, row, entries, name=configuration_name(archived["name"]), document_v1=True)


async def add_local_proxy(db: AsyncSession, config_id: str, revision: int,
                          name: str, kind: str, port: int, username: str, password: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Configuration changed or does not exist")
    entries = decode_native_entries(row["encrypted_native_config"])
    entries.append(local_proxy_entry(name, kind, port, username, password))
    return await _write_native_document(db, row, entries)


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
    return await _write_native_document(db, row, changed)


async def list_managed_xhttp_editor(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration was not found")
    return {"id": row["id"], "name": row["name"], "revision": row["revision"],
            "items": public_managed_xhttp(decode_native_entries(row["encrypted_native_config"]))}


async def add_managed_xhttp(db: AsyncSession, config_id: str, revision: int,
                            name: str, bind_host: str, port: int, path: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Configuration changed or does not exist")
    entries = decode_native_entries(row["encrypted_native_config"])
    entries.append(managed_xhttp_entry(name, bind_host, port, path))
    return await _write_native_document(db, row, entries)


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
    return await _write_native_document(db, row, changed)


async def list_saved_anti_dpi(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    return {"revision": row["revision"], **anti_dpi.public_overview(entries)}


async def list_saved_native_routes(db: AsyncSession, config_id: str, *, document_v1: bool = False) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration was not found")
    decode = _modern_entries if document_v1 else decode_native_entries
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
    entries = _modern_entries(row["encrypted_native_config"])
    return {"id": row["id"], "revision": row["revision"], "listeners": public_native_rule_summaries(entries)}


async def list_saved_listener_dns(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration was not found")
    entries = _modern_entries(row["encrypted_native_config"])
    return {"id": row["id"], "revision": row["revision"], "listeners": public_listener_dns(entries), "scopes": public_dns_scopes(entries)}


async def update_saved_native_route(db: AsyncSession, config_id: str, revision: int,
                                    inbound_name: str, mode: str,
                                    group_name: str | None) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Configuration changed or does not exist")
    entries = decode_native_entries(row["encrypted_native_config"])
    changed = linked_native_route(entries, inbound_name, mode, group_name)
    return await _write_native_document(db, row, changed)


def _public_wireguard_peer_inventory(entries: list[dict], name: str, revision: int) -> dict:
    inventory = public_wg_peers(entries, name)
    targets = public_native_preset_targets(entries)
    slots = next((target["slots"] for target in targets
                  if target["kind"] == "listener" and target["name"] == name), [])
    peer_keys = {"wg.peer_public_key", "wg.pre_shared_key"}
    for peer in inventory["peers"]:
        peer["preset_fields"] = sorted({slot["field"] for slot in slots
                                        if slot.get("peer_index") == peer["index"]
                                        and slot["field"] in peer_keys})
    return {"revision": revision, **inventory}


def _public_native_inbounds(entries: list[dict], revision: int) -> dict:
    """One safe, revision-coherent projection for the unified Inbounds adapter."""
    from app.core_configs_catalog.domain.quic import hysteria_summary

    wireguard = public_wg_listeners(entries)
    return {
        "hysteria": hysteria_summary(entries),
        "endpoints": endpoint_list(entries),
        "revision": revision,
        "proxies": public_local_proxies(entries),
        "xhttp": public_managed_xhttp(entries),
        "wireguard": wireguard,
        "wireguard_peers": [
            _public_wireguard_peer_inventory(entries, listener["name"], revision)
            for listener in wireguard
        ],
        "reality": public_reality_listeners(entries),
        "tls": public_native_tls_listener_targets(entries),
    }


async def list_saved_native_inbound_editor(db: AsyncSession, config_id: str) -> dict:
    """One revision-coherent, secret-free snapshot for the inbound list."""
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    snapshot = _public_native_inbounds(entries, row["revision"])
    dependencies = dependency_index(entries, await repository.list_preset_bindings(db, config_id),
                                    decode_xhttp_publications(row["encrypted_xhttp_publications"]))
    if dependencies:
        snapshot["dependencies"] = dependencies
    return snapshot


async def list_saved_tls_listener_targets(db: AsyncSession, config_id: str) -> dict:
    """Legacy typed TLS query remains available to other authorized consumers."""
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    return {"revision": row["revision"], "items": public_native_tls_listener_targets(entries)}


async def list_saved_wireguard_editor(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration was not found")
    entries = _modern_entries(row["encrypted_native_config"])
    return {"id": row["id"], "revision": row["revision"],
            "items": public_wg_listeners(entries)}


async def list_saved_reality_editor(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration was not found")
    entries = _modern_entries(row["encrypted_native_config"])
    return {"id": row["id"], "revision": row["revision"],
            "items": public_reality_listeners(entries)}


async def list_saved_wireguard_peers(db: AsyncSession, config_id: str, name: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    return _public_wireguard_peer_inventory(entries, name, row["revision"])
