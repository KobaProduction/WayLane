"""Save and apply named BlazeCore documents without exposing their credentials."""

import json
from collections.abc import Callable

from sqlalchemy.ext.asyncio import AsyncSession

from app.composable_presets.domain import CompositionError
from app.core_configs_catalog import anti_dpi, repository
from app.core_configs_catalog.dns import edit_dns_scope, public_dns_scopes, public_listener_dns, update_listener_dns
from app.core_configs_catalog.document import encode_source, project_record, read_source
from app.core_configs_catalog.domain import (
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
from app.core_configs_catalog.egress import (
    append_native_egress_path,
    create_native_egress_group,
    insert_native_egress_hop,
    patch_native_egress_hop,
    remove_native_egress_hop,
    remove_native_egress_path,
    reorder_native_egress_hop,
)
from app.core_configs_catalog.endpoints import edit_endpoint, endpoint_list
from app.core_configs_catalog.native_json_view import (
    apply_document_v1,
    protected_document_v1,
)
from app.core_configs_catalog.preset_overlays import assert_preserved_binding_targets
from app.core_configs_catalog.preset_targets import public_native_preset_targets, public_native_tls_listener_targets
from app.core_configs_catalog.reality import (
    change_reality_listener,
    native_reality_entry,
    public_reality_listeners,
)
from app.core_configs_catalog.routing_rules import change_native_routing_rule, public_native_rule_summaries
from app.core_configs_catalog.wireguard import (
    change_wg_peer,
    new_wg_listener,
    public_wg_listeners,
    public_wg_peers,
    remove_wg_peer,
    update_wg_listener,
)
from app.node_blazecore_native import (
    decode_native_entries,
    set_native_editor,
    validate_document_entries,
    validate_native_entries,
)
from app.node_blazecore_xhttp_publication import decode_xhttp_publications, validate_xhttp_publications
from app.operation.tls_presets import encrypt_private_key


class SavedConfigurationError(ValueError):
    """An expected snapshot or revision precondition failed."""


def _modern_entries(ciphertext: str | None) -> list[dict]:
    """A named editor document is explicit; old stored pilot arrays are not converted."""
    if ciphertext is None:
        raise SavedConfigurationError("This profile is not a modern BlazeCore JSON v1 document")
    try:
        return project_record(read_source(ciphertext))
    except (TypeError, ValueError, KeyError):
        raise SavedConfigurationError("This profile is not a modern BlazeCore JSON v1 document") from None


async def apply_saved_configuration(
    db: AsyncSession, node_uuid: str, config_id: str, *,
    expected_generation: int, expected_profile_revision: int,
    expected_config_revision: int, operation_id: str | None = None,
) -> dict:
    from app.core_configs_catalog import apply_plan

    try:
        return await apply_plan.assign(db, node_uuid, config_id, expected_generation, expected_profile_revision,
                                       expected_config_revision, operation_id, writer=set_native_editor,
                                       modern_entries=_modern_entries)
    except apply_plan.AssignmentPrecondition as exc:
        raise SavedConfigurationError(str(exc)) from exc


async def create_saved_configuration(db: AsyncSession, name: str) -> dict:
    """Create a standalone draft without touching any Node or plaintext secret."""
    return await repository.create_empty_saved(db, configuration_name(name), encrypt_private_key("[]"))


async def list_local_proxy_editor(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration was not found")
    entries = decode_native_entries(row["encrypted_native_config"])
    return {"id": row["id"], "name": row["name"], "revision": row["revision"],
            "items": public_local_proxies(entries)}


async def _validate_native_document(
    db: AsyncSession, row: dict, entries: list[dict], *,
    retained_bindings: list[dict] | None = None, document_v1: bool = False,
) -> dict:
    """Validate the complete graph against bindings retained by this Draft."""
    attached = (retained_bindings if retained_bindings is not None
                else await repository.list_preset_bindings(db, row["id"]))
    if attached:
        decode = _modern_entries if document_v1 else decode_native_entries
        previous = decode(row["encrypted_native_config"])
        try:
            assert_preserved_binding_targets(previous, entries, attached)
        except CompositionError as exc:
            raise SavedConfigurationError(
                "Protected preset target would change; detach its binding before editing",
            ) from exc
    validate = validate_document_entries if document_v1 else validate_native_entries
    names = validate(entries, {})
    publications = decode_xhttp_publications(row["encrypted_xhttp_publications"])
    validate_xhttp_publications(entries, publications)
    return {"listener_count": len(names), "names": names,
            "ports": [int(entry["address"].rsplit(":", 1)[-1])
                      for entry in entries if "name" in entry and "address" in entry],
            "groups": sorted(entry["client_group"] for entry in entries if "client_group" in entry)}


async def _write_native_document(
    db: AsyncSession, row: dict, entries: list[dict], *,
    name: str | None = None, binding_changes: list[dict] | None = None,
    retained_bindings: list[dict] | None = None, skip_archive: bool = False, document_v1: bool = False,
) -> dict:
    summary = await _validate_native_document(
        db, row, entries, retained_bindings=retained_bindings, document_v1=document_v1,
    )
    blob = encode_source(entries) if document_v1 else encrypt_private_key(json.dumps(
        entries, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False,
    ))
    if not await repository.replace_saved_entries(
        db, row["id"], row["revision"], blob, summary,
        name=name, binding_changes=binding_changes, skip_archive=skip_archive,
        renamed=row if "renamed_bindings" in row else None,
    ):
        raise SavedConfigurationError("Configuration changed; reload editor before saving")
    return {"id": row["id"], "revision": row["revision"] + 1,
            "name": name if name is not None else row["name"], "native_summary": summary}


async def list_saved_protected_json(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    return {"id": row["id"], "revision": row["revision"], "mode": "protected-json",
            "document": protected_document_v1(entries, config_id, row["revision"])}


def _apply_editor_inbound_changes(entries: list[dict], changes: list[dict]) -> list[dict]:
    """Apply existing native inbound adapter operations without persisting between them."""
    updated = entries
    for change in changes:
        operation = change["operation"]
        fields = {key: value for key, value in change.items() if key != "operation"}
        if operation in ("hysteria2_create", "hysteria2_update"):
            from app.core_configs_catalog.quic import edit_hysteria

            updated = edit_hysteria(updated, change)
        elif operation == "local_proxy_create":
            updated = [*updated, local_proxy_entry(
                fields["name"], fields["kind"], fields["port"],
                fields["username"], fields["password"],
            )]
        elif operation == "local_proxy_update":
            updated = update_local_proxy_entry(
                updated, name=fields["name"], username=fields.get("username"),
                password=fields.get("password"), port=fields.get("port"),
            )
        elif operation == "xhttp_create":
            updated = [*updated, managed_xhttp_entry(
                fields["name"], fields["bind_host"], fields["port"], fields["path"],
            )]
        elif operation == "xhttp_update":
            updated = update_managed_xhttp_entry(
                updated, name=fields["name"], bind_host=fields["bind_host"],
                port=fields["port"], path=fields["path"],
            )
        elif operation == "wireguard_create":
            updated = [*updated, new_wg_listener(**fields)]
        elif operation == "wireguard_update":
            name = fields.pop("name")
            updated = update_wg_listener(updated, name=name, **fields)
        elif operation == "reality_create":
            fields["vless_user_id"] = str(fields["vless_user_id"])
            updated = [*updated, native_reality_entry(**fields)]
        elif operation == "reality_update":
            updated = change_reality_listener(
                updated, name=fields["name"], bind_host=fields["bind_host"], port=fields["port"],
            )
        elif operation == "wireguard_peer_create":
            updated = change_wg_peer(
                updated, name=fields["name"], index=None, allowed_ip=fields["allowed_ip"],
                public_key=fields["public_key"], pre_shared_key=fields.get("pre_shared_key"),
            )
        elif operation == "wireguard_peer_update":
            updated = change_wg_peer(
                updated, name=fields["name"], index=fields["index"], allowed_ip=fields["allowed_ip"],
                pre_shared_key=fields.get("pre_shared_key"),
                clear_pre_shared_key=fields.get("clear_pre_shared_key", False),
            )
        elif operation == "wireguard_peer_remove":
            updated = remove_wg_peer(updated, name=fields["name"], index=fields["index"])
        else:
            raise ValueError("Unsupported typed inbound editor operation")
    return updated


def _apply_editor_egress_changes(entries: list[dict], changes: list[dict]) -> tuple[list[dict], list[dict]]:
    """Apply typed egress topology edits; path removal waits for default-policy changes."""
    updated = entries
    pending_path_removals: list[dict] = []
    removals = {
        (change["group_name"], change["path_name"])
        for change in changes if change["operation"] == "egress_path_remove"
    }
    creations = {
        (change["group_name"], change["path_name"])
        for change in changes if change["operation"] == "egress_path_create"
    }
    if removals & creations:
        raise ValueError("An egress path cannot be removed and recreated in one document save")

    # New groups must exist before their paths, hops or group policies are applied.
    for change in changes:
        if change["operation"] == "egress_group_create":
            updated = create_native_egress_group(
                updated, name=change["name"], path_name=change["path_name"], hops=change["hops"],
            )
    for change in changes:
        operation = change["operation"]
        if operation == "egress_group_create":
            continue
        if operation == "egress_path_remove":
            pending_path_removals.append(change)
        elif operation == "egress_path_create":
            updated = append_native_egress_path(
                updated, group_name=change["group_name"], path_name=change["path_name"], hops=change["hops"],
            )
        elif operation == "egress_hop_insert":
            updated = insert_native_egress_hop(
                updated, group_name=change["group_name"], path_name=change["path_name"],
                position=change["position"], hop=change["hop"],
            )
        elif operation == "egress_hop_patch":
            updated = patch_native_egress_hop(
                updated, group_name=change["group_name"], path_name=change["path_name"],
                hop_index=change["hop_index"], changes=change["changes"],
            )
        elif operation == "egress_hop_reorder":
            updated = reorder_native_egress_hop(
                updated, group_name=change["group_name"], path_name=change["path_name"],
                from_index=change["from_index"], to_index=change["to_index"],
            )
        elif operation == "egress_hop_remove":
            updated = remove_native_egress_hop(
                updated, group_name=change["group_name"], path_name=change["path_name"],
                hop_index=change["hop_index"],
            )
        else:
            raise ValueError("Unsupported typed egress editor operation")
    return updated, pending_path_removals


def _apply_editor_anti_dpi_changes(entries: list[dict], changes: list[dict]) -> list[dict]:
    """Apply Anti-DPI dependencies in order: profiles, bindings, profile edits/removals."""
    updated = entries
    for change in changes:
        if change["operation"] == "anti_dpi_profile_create":
            updated = anti_dpi.upsert_profile(
                updated, name=change["name"], strategy=change["strategy"], options=change["options"],
            )
    for change in changes:
        operation = change["operation"]
        if operation == "anti_dpi_profile_create":
            continue
        if operation == "anti_dpi_direct_create":
            updated = anti_dpi.create_direct_outbound(
                updated, name=change["name"], binding=change["binding"],
            )
        elif operation == "anti_dpi_direct_update":
            updated = anti_dpi.update_direct_outbound(
                updated, name=change["name"], binding=change["binding"],
            )
        elif operation == "anti_dpi_automatic_set":
            updated = anti_dpi.configure_automatic(
                updated, inbound=change["inbound"], target=change["target"],
                profiles=change["profiles"], transport=change["transport"],
                fallback=change.get("fallback"),
            )
        elif operation == "anti_dpi_automatic_remove":
            updated = anti_dpi.configure_automatic(
                updated, inbound=change["inbound"], target="", profiles=[], clear=True,
            )
        elif operation not in {"anti_dpi_profile_update", "anti_dpi_profile_remove"}:
            raise ValueError("Unsupported typed Anti-DPI editor operation")
    for change in changes:
        operation = change["operation"]
        if operation == "anti_dpi_profile_update":
            updated = anti_dpi.upsert_profile(
                updated, name=change["name"], strategy=change["strategy"],
                options=change["options"], replace=True,
            )
        elif operation == "anti_dpi_profile_remove":
            updated = anti_dpi.remove_profile(updated, change["name"])
    return updated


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
    for change in entry_changes or []:
        if change["operation"].startswith("policy_"):
            from app.core_configs_catalog.policies import edit_policy

            updated = edit_policy(updated, change)
        elif change["operation"] == "reload_grace":
            if reload_grace_edit is None:
                raise ValueError("Modern editor controls are unavailable")
            updated = reload_grace_edit(updated, change)
        elif change["operation"] in ("path_set", "path_remove"):
            from app.core_configs_catalog.paths import edit_path

            updated = edit_path(updated, change)
        elif change["operation"] == "endpoint_edit":
            updated = edit_endpoint(updated, change)
        elif change["operation"] == "native_entries_append":
            updated = append_native_operator_entries(updated, change["entries"])
        elif change["operation"] == "native_entry_replace":
            updated = replace_native_operator_entry(
                updated, kind=change["kind"], name=change["name"], replacement=change["entry"],
            )
    updated, pending_path_removals = _apply_editor_egress_changes(updated, egress_changes or [])
    updated = _apply_editor_anti_dpi_changes(updated, anti_dpi_changes or [])
    seen_dns: set[str] = set()
    for change in dns_changes or []:
        name = change["name"]
        if change["operation"].startswith("scope_dns_"):
            updated = edit_dns_scope(updated, change)
            continue
        if name in seen_dns:
            raise ValueError("A listener DNS mapping may be edited only once per document save")
        seen_dns.add(name)
        updated = update_listener_dns(
            updated, name, change["servers"] if change["operation"] == "listener_dns_set" else None,
        )
    seen_groups: set[str] = set()
    for change in group_policies or []:
        group_name = change["name"]
        if group_name in seen_groups:
            raise ValueError("A client group may be edited only once per document save")
        seen_groups.add(group_name)
        probe = ({key: change.get(key) for key in ("url", "interval", "timeout", "tolerance", "lazy")}
                 if change["strategy"] == "url-test" else None)
        updated = change_native_group_policy(updated, group_name, change["strategy"], change.get("default"), probe)
    for change in pending_path_removals:
        updated = remove_native_egress_path(
            updated, group_name=change["group_name"], path_name=change["path_name"],
        )
    seen_routes: set[str] = set()
    for change in routing_links or []:
        inbound_name = change["name"]
        if inbound_name in seen_routes:
            raise ValueError("An inbound route may be edited only once per document save")
        seen_routes.add(inbound_name)
        updated = linked_native_route(updated, inbound_name, change["mode"], change.get("group_name"))
    # Apply typed conditions after the simple fallback is rebound: both actions
    # may be staged in one document, while the old single-rule editor remains strict.
    for change in rule_changes or []:
        updated = change_native_routing_rule(updated, **change)
    seen_entries: set[tuple[str, str]] = set()
    for change in entry_changes or []:
        if change["operation"] != "native_entry_remove":
            continue
        target = (change["kind"], change["name"])
        if target in seen_entries:
            raise ValueError("A native entry may be removed only once per document save")
        seen_entries.add(target)
        updated = remove_native_operator_entry(updated, kind=target[0], name=target[1])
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
    from app.core_configs_catalog.quic import hysteria_summary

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
