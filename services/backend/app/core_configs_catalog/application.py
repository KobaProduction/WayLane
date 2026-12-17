"""Save and apply named BlazeCore documents without exposing their credentials."""

import json

from sqlalchemy.ext.asyncio import AsyncSession

from app.composable_presets.domain import CompositionError
from app.core_configs_catalog import anti_dpi, preset_bindings, repository
from app.core_configs_catalog.dns import edit_dns_scope, public_dns_scopes, public_listener_dns, update_listener_dns
from app.core_configs_catalog.document import encode_source, is_document_source, project_record, read_source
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
    change_native_egress_hop_endpoint,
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
from app.core_configs_catalog.rename import renamed_row
from app.core_configs_catalog.routing_rules import change_native_routing_rule, public_native_rule_summaries
from app.core_configs_catalog.wireguard import (
    change_wg_peer,
    new_wg_listener,
    public_wg_listeners,
    public_wg_peers,
    remove_wg_peer,
    update_wg_listener,
)
from app.db.base import begin_immediate_if_sqlite
from app.node_blazecore_native import (
    BlazeDocumentEditorInput,
    BlazeNativeEditorInput,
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


async def capture_node_configuration(db: AsyncSession, node_uuid: str, name: str) -> dict:
    name = configuration_name(name)
    current = await repository.node_snapshot(db, node_uuid)
    if (not current or current["status"] != "applied"
            or current["revision"] != current["applied_revision"]
            or not current["encrypted_native_config"]):
        raise SavedConfigurationError("Node must have an applied native BlazeCore profile")
    # Copy protected ciphertext, not decrypted source/peer credentials.
    return await repository.save_snapshot(db, name, current)


async def apply_saved_configuration(
    db: AsyncSession, node_uuid: str, config_id: str, *,
    expected_generation: int, expected_profile_revision: int,
    expected_config_revision: int, operation_id: str | None = None,
) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration was not found")
    if row["revision"] != expected_config_revision:
        raise SavedConfigurationError("Saved configuration changed; reload before applying")
    from app.core_configs_catalog.preset_bindings import compiled_saved_entries

    if operation_id:
        _modern_entries(row["encrypted_native_config"])
    elif is_document_source(row["encrypted_native_config"]):
        raise SavedConfigurationError("Use a confirmed apply plan for a BlazeCore JSON v1 document")
    rollback = None
    if operation_id:
        from app.core_configs_catalog.apply_plan import lookup, previous_profile

        plan = await lookup(db, config_id, operation_id)
        if plan.get("rollback_revision"):
            rollback = await previous_profile(db, node_uuid, config_id, expected_generation, plan["rollback_revision"])
    entries = (_modern_entries(rollback["encrypted_native_config"]) if rollback
               else await compiled_saved_entries(db, row, document_v1=operation_id is not None))
    publications = decode_xhttp_publications((rollback or row)["encrypted_xhttp_publications"])
    input_type = BlazeDocumentEditorInput if operation_id else BlazeNativeEditorInput
    body = input_type(
        expected_generation=expected_generation, expected_revision=expected_profile_revision,
        entries=entries, publications=publications,
    )
    # Existing owner CAS + Node preflight pipeline is reused unchanged.
    return await set_native_editor(db, node_uuid, body,
                                   source_config_id=config_id,
                                   source_config_revision=row["revision"], operation_id=operation_id)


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


async def list_editor_controls(db: AsyncSession, config_id: str) -> dict:
    from app.core_configs_catalog.editor_controls import editor_controls

    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration does not exist")
    return {"revision": row["revision"], "controls": editor_controls(_modern_entries(row["encrypted_native_config"]))}


async def list_saved_protected_json(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    return {"id": row["id"], "revision": row["revision"], "mode": "protected-json",
            "document": protected_document_v1(entries, config_id, row["revision"])}


async def update_saved_protected_json(db: AsyncSession, config_id: str, revision: int, edited: dict) -> dict:
    return await update_saved_editor_document(db, config_id, revision, protected_document=edited)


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
) -> list[dict]:
    updated = _apply_editor_inbound_changes(original, inbound_changes or [])
    for change in entry_changes or []:
        if change["operation"].startswith("policy_"):
            from app.core_configs_catalog.policies import edit_policy

            updated = edit_policy(updated, change)
        elif change["operation"] == "reload_grace":
            from app.core_configs_catalog.editor_controls import edit_reload_grace

            updated = edit_reload_grace(updated, change)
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


async def _draft_source(db: AsyncSession, config_id: str, original: list[dict],
                        changes: list[dict] | None) -> list[dict]:
    from app.core_configs_catalog.document import import_document
    from app.db import editor_history

    sources = [change for change in changes or [] if change["operation"] in {"restore_document", "import_document"}]
    if not sources:
        return original
    if len(sources) != 1 or not changes or changes[0] is not sources[0]:
        raise ValueError("Choose one initial draft source")
    source = sources[0]
    if source["operation"] == "import_document":
        if config_id != "new" or original:
            raise ValueError("Import requires a new configuration")
        result = import_document(source["document"])
        validate_document_entries(result, {})
        return result
    snapshot = await editor_history.snapshot(db, f"blazecore:{config_id}", source["revision"])
    if not snapshot:
        raise SavedConfigurationError("Archived version unavailable")
    return _modern_entries(snapshot["graph"])


async def preview_saved_editor_document(
    db: AsyncSession, config_id: str, revision: int, *,
    inbound_changes: list[dict] | None = None,
    egress_changes: list[dict] | None = None,
    anti_dpi_changes: list[dict] | None = None,
    preset_binding_changes: list[dict] | None = None,
    routing_links: list[dict] | None = None,
    group_policies: list[dict] | None = None,
    dns_changes: list[dict] | None = None,
    rule_changes: list[dict] | None = None,
    entry_changes: list[dict] | None = None,
    protected_document: dict | None = None,
) -> dict:
    """Return the same native document after staged adapter operations, without writing it."""
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed; reload editor before previewing")
    before_changes = row
    if any(change["operation"] == "rename_object" for change in entry_changes or []):
        row = renamed_row(row, await repository.list_preset_bindings(db, config_id), entry_changes)
    original = _modern_entries(row["encrypted_native_config"])
    updated = _apply_editor_document_changes(
        await _draft_source(db, config_id, original, entry_changes), config_id, revision, inbound_changes=inbound_changes,
        egress_changes=egress_changes, anti_dpi_changes=anti_dpi_changes,
        routing_links=routing_links, group_policies=group_policies, dns_changes=dns_changes,
        rule_changes=rule_changes, entry_changes=entry_changes, protected_document=protected_document,
    )
    try:
        binding_preview = await preset_bindings.preview_document_binding_changes(
            db, row, updated, preset_binding_changes or [],
        )
    except preset_bindings.BindingConflict as exc:
        raise SavedConfigurationError(str(exc)) from exc
    retained = binding_preview["retained"]
    before = _modern_entries(before_changes["encrypted_native_config"]) if before_changes is not row else original
    summary = await _validate_native_document(db, row, updated, retained_bindings=retained, document_v1=True)
    from app.core_configs_catalog.editor_controls import editor_controls

    dependencies = dependency_index(updated, binding_preview["workspace"]["bindings"],
                                    decode_xhttp_publications(row["encrypted_xhttp_publications"]))
    return {
        "id": row["id"], "name": row["name"], "revision": revision,
        "native_summary": summary,
        "preset_bindings": binding_preview["workspace"],
        "preset_preview": binding_preview["preview"],
        "controls": editor_controls(updated),
        "base_document": protected_document_v1(before, config_id, revision),
        "document": protected_document_v1(updated, config_id, revision),
        "inbounds": {**_public_native_inbounds(updated, revision), "dependencies": dependencies},
        "dns": {"revision": revision, "listeners": public_listener_dns(updated), "scopes": public_dns_scopes(updated)},
        "routing_rules": {"revision": revision, "listeners": public_native_rule_summaries(updated)},
        "routing_graph": {"id": row["id"], "revision": revision, **public_native_routes(updated),
                          "dependencies": dependencies},
        "anti_dpi": {"revision": revision, **anti_dpi.public_overview(updated)},
    }


async def update_saved_editor_document(
    db: AsyncSession, config_id: str, revision: int, *,
    name: str | None = None,
    inbound_changes: list[dict] | None = None,
    egress_changes: list[dict] | None = None,
    anti_dpi_changes: list[dict] | None = None,
    preset_binding_changes: list[dict] | None = None,
    routing_links: list[dict] | None = None,
    group_policies: list[dict] | None = None,
    dns_changes: list[dict] | None = None,
    rule_changes: list[dict] | None = None,
    entry_changes: list[dict] | None = None,
    protected_document: dict | None = None,
) -> dict:
    """Apply one editor Draft under a single CAS and revision increment.

    Only typed native operations and guarded JSON replacements are accepted.
    Protected fields are resolved against the post-adapter revision-bound
    projection; plaintext and unknown native fields stay behind the Backend.
    No Node apply occurs.
    """
    creating = config_id == "new"
    projection_id = config_id
    if preset_binding_changes or creating:
        await begin_immediate_if_sqlite(db)
    if creating:
        created = await repository.create_empty_saved(
            db, configuration_name(name or ""), encode_source([]), commit=False,
        )
        config_id = created["id"]
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed; reload editor before saving")
    _modern_entries(row["encrypted_native_config"])
    if any(change["operation"] == "rename_object" for change in entry_changes or []):
        row = renamed_row(row, await repository.list_preset_bindings(db, config_id), entry_changes)
    original = _modern_entries(row["encrypted_native_config"])
    updated = _apply_editor_document_changes(
        await _draft_source(db, projection_id, original, entry_changes), projection_id, revision, inbound_changes=inbound_changes,
        egress_changes=egress_changes, anti_dpi_changes=anti_dpi_changes, routing_links=routing_links,
        group_policies=group_policies, dns_changes=dns_changes,
        rule_changes=rule_changes, entry_changes=entry_changes, protected_document=protected_document,
    )
    if name is not None:
        name = configuration_name(name)
    if updated == original and not preset_binding_changes and "renamed_bindings" not in row:
        if creating:
            await db.commit()
            return created
        if name is not None and name != row["name"]:
            if not await repository.rename_saved(db, config_id, revision, name):
                raise SavedConfigurationError("Saved configuration changed; reload editor before saving")
            return {"id": row["id"], "name": name, "revision": revision + 1,
                    "native_summary": row["native_summary"]}
        return {"id": row["id"], "name": row["name"], "revision": revision, "unchanged": True}
    if not preset_binding_changes and "renamed_bindings" not in row:
        return await _write_native_document(db, row, updated, name=name, skip_archive=creating, document_v1=True)

    try:
        binding_preview = await preset_bindings.preview_document_binding_changes(
            db, row, updated, preset_binding_changes or [],
        )
    except preset_bindings.BindingConflict as exc:
        raise SavedConfigurationError(str(exc)) from exc
    retained = binding_preview["retained"]
    return await _write_native_document(
        db, row, updated, name=name,
        binding_changes=binding_preview["normalized"],
        retained_bindings=retained, skip_archive=creating, document_v1=True,
    )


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


async def duplicate_saved_configuration(db: AsyncSession, config_id: str,
                                        expected_revision: int, name: str) -> dict:
    copied = await repository.copy_saved(db, config_id, expected_revision, configuration_name(name))
    if copied is None:
        raise SavedConfigurationError("Saved configuration changed or was removed")
    return copied


async def remove_saved_configuration(db: AsyncSession, config_id: str,
                                     expected_revision: int) -> None:
    result = await repository.delete_unassigned(db, config_id, expected_revision)
    if result == "changed":
        raise SavedConfigurationError("Saved configuration changed or was removed")
    if result == "assigned":
        raise SavedConfigurationError("Configuration is assigned to a Node; unassign it before deleting")


async def list_saved_anti_dpi(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    return {"revision": row["revision"], **anti_dpi.public_overview(entries)}


async def modify_saved_anti_dpi(db: AsyncSession, config_id: str, revision: int,
                                operation: str, **fields) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved BlazeCore configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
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
    updated = edits[operation](entries, **fields)
    if updated == entries:
        return {"id": row["id"], "revision": revision, "unchanged": True}
    return await _write_native_document(db, row, updated, document_v1=True)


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


async def append_saved_native_entries(db: AsyncSession, config_id: str,
                                      revision: int, additions: list[dict]) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed or does not exist")
    current = _modern_entries(row["encrypted_native_config"])
    entries = append_native_operator_entries(current, additions)
    return await _write_native_document(db, row, entries, document_v1=True)


async def update_saved_native_group_policy(db: AsyncSession, config_id: str,
                                           revision: int, name: str,
                                           strategy: str, default: str | None) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    changed = change_native_group_policy(entries, name, strategy, default)
    return await _write_native_document(db, row, changed, document_v1=True)


async def remove_saved_native_entry(db: AsyncSession, config_id: str,
                                    revision: int, kind: str, name: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved BlazeCore configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    updated = remove_native_operator_entry(entries, kind=kind, name=name)
    return await _write_native_document(db, row, updated, document_v1=True)


async def replace_saved_native_entry(db: AsyncSession, config_id: str,
                                     revision: int, kind: str, name: str,
                                     replacement: dict) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    changed = replace_native_operator_entry(
        entries, kind=kind, name=name, replacement=replacement,
    )
    return await _write_native_document(db, row, changed, document_v1=True)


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


async def add_saved_wireguard_listener(
    db: AsyncSession, config_id: str, revision: int, **fields,
) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    entries.append(new_wg_listener(**fields))
    return await _write_native_document(db, row, entries, document_v1=True)


async def patch_saved_wireguard_listener(
    db: AsyncSession, config_id: str, revision: int, name: str, **fields,
) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    changed = update_wg_listener(entries, name=name, **fields)
    return await _write_native_document(db, row, changed, document_v1=True)


async def list_saved_reality_editor(db: AsyncSession, config_id: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration was not found")
    entries = _modern_entries(row["encrypted_native_config"])
    return {"id": row["id"], "revision": row["revision"],
            "items": public_reality_listeners(entries)}


async def add_saved_reality_listener(db: AsyncSession, config_id: str,
                                    revision: int, **fields) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    entries.append(native_reality_entry(**fields))
    return await _write_native_document(db, row, entries, document_v1=True)


async def patch_saved_reality_listener(db: AsyncSession, config_id: str,
                                      revision: int, name: str,
                                      bind_host: str, port: int) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    changed = change_reality_listener(entries, name=name, bind_host=bind_host, port=port)
    return await _write_native_document(db, row, changed, document_v1=True)


async def list_saved_wireguard_peers(db: AsyncSession, config_id: str, name: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError("Saved BlazeCore configuration does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    return _public_wireguard_peer_inventory(entries, name, row["revision"])


async def save_saved_wireguard_peer(db: AsyncSession, config_id: str, revision: int,
                                   name: str, *, index: int | None, allowed_ip: str,
                                   public_key: str | None = None,
                                   pre_shared_key: str | None = None,
                                   clear_pre_shared_key: bool = False) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    updated = change_wg_peer(entries, name=name, index=index,
                             allowed_ip=allowed_ip, public_key=public_key,
                             pre_shared_key=pre_shared_key,
                             clear_pre_shared_key=clear_pre_shared_key)
    return await _write_native_document(db, row, updated, document_v1=True)


async def delete_saved_wireguard_peer(db: AsyncSession, config_id: str, revision: int,
                                     name: str, index: int) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    updated = remove_wg_peer(entries, name=name, index=index)
    return await _write_native_document(db, row, updated, document_v1=True)


async def add_saved_native_egress(db: AsyncSession, config_id: str, revision: int,
                                  *, name: str, path_name: str, hops: list[dict]) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    updated = create_native_egress_group(entries, name=name, path_name=path_name, hops=hops)
    return await _write_native_document(db, row, updated, document_v1=True)


async def add_saved_native_egress_path(db: AsyncSession, config_id: str, revision: int,
                                       *, group_name: str, path_name: str,
                                       hops: list[dict]) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    updated = append_native_egress_path(entries, group_name=group_name,
                                        path_name=path_name, hops=hops)
    return await _write_native_document(db, row, updated, document_v1=True)


async def delete_saved_native_egress_path(db: AsyncSession, config_id: str,
                                          revision: int, *, group_name: str,
                                          path_name: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    updated = remove_native_egress_path(entries, group_name=group_name, path_name=path_name)
    return await _write_native_document(db, row, updated, document_v1=True)


async def patch_saved_native_egress_endpoint(
    db: AsyncSession, config_id: str, revision: int, *, group_name: str,
    path_name: str, hop_index: int, endpoint: str,
) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    updated = change_native_egress_hop_endpoint(
        entries, group_name=group_name, path_name=path_name,
        hop_index=hop_index, endpoint=endpoint,
    )
    return await _write_native_document(db, row, updated, document_v1=True)


async def patch_saved_native_egress_hop(
    db: AsyncSession, config_id: str, revision: int, *, group_name: str,
    path_name: str, hop_index: int, changes: dict,
) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    updated = patch_native_egress_hop(
        entries, group_name=group_name, path_name=path_name,
        hop_index=hop_index, changes=changes,
    )
    return await _write_native_document(db, row, updated, document_v1=True)


async def insert_saved_native_egress_hop(
    db: AsyncSession, config_id: str, revision: int, *, group_name: str,
    path_name: str, position: int, hop: dict,
) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    updated = insert_native_egress_hop(
        entries, group_name=group_name, path_name=path_name,
        position=position, hop=hop,
    )
    return await _write_native_document(db, row, updated, document_v1=True)


async def reorder_saved_native_egress_hop(
    db: AsyncSession, config_id: str, revision: int, *, group_name: str,
    path_name: str, from_index: int, to_index: int,
) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    updated = reorder_native_egress_hop(entries, group_name=group_name, path_name=path_name,
                                        from_index=from_index, to_index=to_index)
    return await _write_native_document(db, row, updated, document_v1=True)


async def remove_saved_native_egress_hop(
    db: AsyncSession, config_id: str, revision: int, *, group_name: str,
    path_name: str, hop_index: int,
) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None or row["revision"] != revision:
        raise SavedConfigurationError("Saved configuration changed or does not exist")
    entries = _modern_entries(row["encrypted_native_config"])
    updated = remove_native_egress_hop(entries, group_name=group_name,
                                       path_name=path_name, hop_index=hop_index)
    return await _write_native_document(db, row, updated, document_v1=True)
