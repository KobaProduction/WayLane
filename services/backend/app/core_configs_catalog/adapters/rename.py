"""Rewrite only typed references. Arbitrary names, credentials and SNI keys are opaque."""

from copy import deepcopy

from app.blazecore_native_gate.adapters.document import validate_document_entries
from app.blazecore_xhttp.adapters import decode_xhttp_publications, encode_xhttp_publications
from app.core_catalog_fields.domain.codec import project_record
from app.core_configs_catalog.adapters.document import encode_source, read_source
from app.core_configs_catalog.adapters.preset_overlays import named_pointer, target_identity
from app.core_configs_catalog.domain.rename import rename_entry


def _check_bound_owners(entries, attached) -> None:
    for binding in attached:
        if pointer := binding.get("target_pointer"):
            if target_identity(entries, pointer) != binding["target_identity"]:
                raise ValueError("Stale preset owner")
            binding["target_pointer"] = named_pointer(entries, pointer)


def _rewrite_bound_owners(entries, attached, before, after) -> None:
    for binding in attached:
        pointer = binding.get("target_pointer")
        if pointer and (pointer == before or pointer.startswith(before + "/")):
            binding["target_pointer"] = after + pointer[len(before):]
            binding["target_identity"] = target_identity(entries, binding["target_pointer"])


def _apply_rename(entries, attached, publications, change):
    old, new = change["name"], change["new_name"]
    _check_bound_owners(entries, attached)
    before, after = rename_entry(entries, change["kind"], old, new)
    validate_document_entries(entries, {})
    if change["kind"] == "listener":
        publications = [item.model_copy(update={"name": new}) if item.name == old else item for item in publications]
    _rewrite_bound_owners(entries, attached, before, after)
    return publications


def renamed_row(row, bindings, changes):
    renames = [c for c in changes or [] if c["operation"] == "rename_object"]
    if not renames:
        return row
    entries = project_record(read_source(row["encrypted_native_config"]))
    publications = decode_xhttp_publications(row["encrypted_xhttp_publications"])
    attached = deepcopy(bindings)
    for change in renames:
        publications = _apply_rename(entries, attached, publications, change)
    return {**row, "encrypted_native_config": encode_source(entries),
            "encrypted_xhttp_publications": encode_xhttp_publications(publications), "renamed_bindings": attached}
