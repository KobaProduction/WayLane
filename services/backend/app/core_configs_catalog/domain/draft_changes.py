"""Pure composition of local draft changes before validation or persistence."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

from . import (
    anti_dpi,
    append_native_operator_entries,
    change_native_group_policy,
    linked_native_route,
    local_proxy_entry,
    managed_xhttp_entry,
    remove_native_operator_entry,
    replace_native_operator_entry,
    update_local_proxy_entry,
    update_managed_xhttp_entry,
)
from .dns import edit_dns_scope, update_listener_dns
from .egress import (
    append_native_egress_path,
    create_native_egress_group,
    insert_native_egress_hop,
    patch_native_egress_hop,
    remove_native_egress_hop,
    remove_native_egress_path,
    reorder_native_egress_hop,
)
from .endpoints import edit_endpoint
from .inbound_transport import switch_inbound
from .paths import edit_path
from .policies import edit_policy
from .quic import edit_hysteria
from .reality import change_reality_listener, native_reality_entry
from .routing_rules import change_native_routing_rule
from .wireguard import change_wg_peer, new_wg_listener, remove_wg_peer, update_wg_listener

type NativeEntries = list[dict]
type NativeChangeList = list[dict] | None
type CertificateValidation = Callable[[str, str], object]
type ReloadGraceEdit = Callable[[NativeEntries, dict], NativeEntries]


@dataclass(frozen=True)
class NativeDraftCodecs:
    validate_certificate: CertificateValidation
    source_record: Callable[[NativeEntries], dict]
    apply_protected_document: Callable[[NativeEntries, dict, str, int], NativeEntries]
    edit_reload_grace: ReloadGraceEdit | None = None
    project_document: Callable[[NativeEntries, str, int], dict] | None = None


class DraftChanges(Protocol):
    """The native edits and revision only, without persistence or preset binding writes."""

    @property
    def config_id(self) -> str: ...
    @property
    def revision(self) -> int: ...
    @property
    def inbound_changes(self) -> NativeChangeList: ...
    @property
    def entry_changes(self) -> NativeChangeList: ...
    @property
    def egress_changes(self) -> NativeChangeList: ...
    @property
    def anti_dpi_changes(self) -> NativeChangeList: ...
    @property
    def dns_changes(self) -> NativeChangeList: ...
    @property
    def group_policies(self) -> NativeChangeList: ...
    @property
    def routing_links(self) -> NativeChangeList: ...
    @property
    def rule_changes(self) -> NativeChangeList: ...
    @property
    def protected_document(self) -> dict | None: ...


def _apply_editor_inbound_changes(
    entries: NativeEntries, changes: list[dict], validate_certificate: CertificateValidation,
) -> NativeEntries:
    """Apply typed listener edits without persisting an intermediate graph."""
    for change in changes:
        operation = change["operation"]
        fields = {key: value for key, value in change.items() if key != "operation"}
        if operation == "inbound_switch":
            entries = switch_inbound(entries, change, validate_certificate)
        elif operation == "endpoint_edit" and change["direction"] == "inbound":
            entries = edit_endpoint(entries, change, validate_certificate=validate_certificate)
        elif operation in ("hysteria2_create", "hysteria2_update"):
            entries = edit_hysteria(entries, change, validate_certificate=validate_certificate)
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
        if fields.get("vless_user_id") is not None:
            fields["vless_user_id"] = str(fields["vless_user_id"])
        return [*entries, native_reality_entry(**fields)]
    if operation == "reality_update":
        return change_reality_listener(entries, **fields)
    raise ValueError("Unsupported typed inbound editor operation")


def _apply_proxy_change(entries: list[dict], operation: str, fields: dict) -> list[dict]:
    if operation == "local_proxy_create":
        return [*entries, local_proxy_entry(
            fields["name"], fields["kind"], fields["port"], fields.get("username"), fields.get("password"), fields.get("users"),
        )]
    if operation == "local_proxy_update":
        return update_local_proxy_entry(
            entries, name=fields["name"], username=fields.get("username"),
            password=fields.get("password"), port=fields.get("port"), users=fields.get("users"),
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


def _apply_editor_entry_updates(
    entries: NativeEntries, changes: list[dict], codecs: NativeDraftCodecs,
) -> NativeEntries:
    for change in changes:
        op = change["operation"]
        if op.startswith("policy_"):
            entries = edit_policy(entries, change, source_record_from_entries=codecs.source_record)
        elif op == "reload_grace":
            if codecs.edit_reload_grace is None:
                raise ValueError("Modern editor controls are unavailable")
            entries = codecs.edit_reload_grace(entries, change)
        elif op in ("path_set", "path_remove"):
            entries = edit_path(entries, change)
        else:
            entries = _apply_editor_native_entry_update(entries, change, codecs.validate_certificate)
    return entries


def _apply_editor_native_entry_update(
    entries: NativeEntries, change: dict, validate_certificate: CertificateValidation,
) -> NativeEntries:
    op = change["operation"]
    if op == "endpoint_edit":
        return edit_endpoint(entries, change, validate_certificate=validate_certificate)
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


def _apply_target_changes(entries: NativeEntries, draft: DraftChanges, codecs: NativeDraftCodecs) -> NativeEntries:
    changes = [item for item in draft.entry_changes or [] if item["operation"] == "reality_targets_update"]
    if not changes:
        return entries
    if not codecs.project_document:
        raise ValueError("REALITY target projection is unavailable")
    for change in changes:
        view = codecs.project_document(entries, draft.config_id, draft.revision)
        protocol = view["inbounds"].get(change["name"], {}).get("protocol", {})
        if protocol.get("type") != "tls" or "reality_targets" not in protocol:
            raise ValueError("Missing REALITY target")
        protocol["reality_targets"] = change["targets"]
        entries = codecs.apply_protected_document(entries, view, draft.config_id, draft.revision)
    return entries


def apply_draft_changes(original: NativeEntries, draft: DraftChanges, codecs: NativeDraftCodecs) -> NativeEntries:
    updated = _apply_editor_inbound_changes(original, draft.inbound_changes or [], codecs.validate_certificate)
    updated = _apply_editor_entry_updates(updated, draft.entry_changes or [], codecs)
    updated, removals = _apply_editor_egress_changes(updated, draft.egress_changes or [])
    updated = _apply_editor_anti_dpi_changes(updated, draft.anti_dpi_changes or [])
    updated = _apply_editor_dns_changes(updated, draft.dns_changes or [])
    updated = _apply_editor_group_policies(updated, draft.group_policies or [])
    for change in removals:
        updated = remove_native_egress_path(updated, group_name=change["group_name"], path_name=change["path_name"])
    updated = _apply_editor_route_changes(updated, draft.routing_links or [], draft.rule_changes or [])
    updated = _apply_editor_entry_removals(updated, draft.entry_changes or [])
    updated = _apply_target_changes(updated, draft, codecs)
    if draft.protected_document is not None:
        updated = codecs.apply_protected_document(updated, draft.protected_document, draft.config_id, draft.revision)
    return updated
