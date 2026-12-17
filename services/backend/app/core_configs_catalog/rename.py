"""Rewrite only typed references. Arbitrary names, credentials and SNI keys are opaque."""

from copy import deepcopy

from app.core_configs_catalog.document import encode_source, project_record, read_source
from app.core_configs_catalog.preset_overlays import entry_pointer, named_pointer, target_identity
from app.node_blazecore_native import validate_document_entries
from app.node_blazecore_xhttp_publication import decode_xhttp_publications, encode_xhttp_publications


def _reference(value, old, new):
    if isinstance(value, str):
        return new if value == old else value
    if isinstance(value, list):
        return [_reference(item, old, new) for item in value]
    if isinstance(value, dict):
        for key in ("chain", "pool", "client_chain", "client_chains"):
            if key in value:
                value[key] = _reference(value[key], old, new)
    return value


def _rename(entries, kind, old, new):
    key = "name" if kind == "listener" else "client_group"
    matches = [e for e in entries if e.get(key) == old]
    if len(matches) != 1 or old == new or new in {"direct", "allow-all-direct", "block-all"}:
        raise ValueError("Invalid rename")
    target = matches[0]
    prefix = entry_pointer(target)
    target[key] = new
    if kind == "group":
        for entry in entries:
            members = entry.get("client_chains")
            if entry.get("default") == old and isinstance(members, list) and {"chain": [old]} in members:
                entry["default"] = new
            _reference(entry, old, new)
            for rule in entry.get("rules", []):
                _reference(rule, old, new)
            sections = entry.get("document_sections", {})
            for chain in sections.get("chains", {}).values():
                _reference(chain, old, new)
            for section in ("routing", "rule_sets"):
                for policy in sections.get(section, {}).values():
                    actions = [item["action"] for item in policy.get("rules", []) if isinstance(item, dict)]
                    for action in [policy.get("default", {}), *actions]:
                        if action.get("target") == old:
                            action["target"] = new
    return prefix, entry_pointer(target)


def renamed_row(row, bindings, changes):
    renames = [c for c in changes or [] if c["operation"] == "rename_object"]
    if not renames:
        return row
    entries = project_record(read_source(row["encrypted_native_config"]))
    publications = decode_xhttp_publications(row["encrypted_xhttp_publications"])
    attached = deepcopy(bindings)
    for change in renames:
        old, new = change["name"], change["new_name"]
        for binding in attached:
            if pointer := binding.get("target_pointer"):
                if target_identity(entries, pointer) != binding["target_identity"]:
                    raise ValueError("Stale preset owner")
                binding["target_pointer"] = named_pointer(entries, pointer)
        before, after = _rename(entries, change["kind"], old, new)
        validate_document_entries(entries, {})
        if change["kind"] == "listener":
            publications = [item.model_copy(update={"name": new}) if item.name == old else item for item in publications]
        for binding in attached:
            pointer = binding.get("target_pointer")
            if pointer and (pointer == before or pointer.startswith(before + "/")):
                binding["target_pointer"] = after + pointer[len(before):]
                binding["target_identity"] = target_identity(entries, binding["target_pointer"])
    return {**row, "encrypted_native_config": encode_source(entries),
            "encrypted_xhttp_publications": encode_xhttp_publications(publications), "renamed_bindings": attached}
