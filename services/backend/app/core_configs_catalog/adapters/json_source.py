"""Owner JSON view. References describe bindings, never instructions to look up new secrets."""

import json
from copy import deepcopy

from app.composable_presets.domain.semantics import PORTABLE_REALITY, PORTABLE_ROUTING
from app.core_catalog_fields.domain.codec import import_document, project_record, source_record
from app.core_configs_catalog.adapters.preset_overlays import named_pointer
from app.core_configs_catalog.domain.owner_pointer import pointer_position, pointer_tokens


def _put_reference(document: dict, parts: list[str], binding: dict, ref: dict) -> None:
    if parts[0] == "inbounds" and parts[2:] == ["rules"]:
        parts = ["routing", document["inbounds"][parts[1]]["routing"], "rules"]
    parent, key = pointer_position(document, parts)
    if binding["kind"] == PORTABLE_REALITY:
        parent[key].update(private_key=ref, short_ids=ref)
    elif binding["kind"] == "tls-pair":
        parent[key].update(cert=ref, key=ref)
    elif binding["insertion_mode"] == "concat" or binding["kind"] == PORTABLE_ROUTING:
        parent[key].append(ref)
    elif binding["insertion_mode"] == "merge":
        parent[key]["$merge"] = ref
    else:
        parent[key] = ref


def referenced_source(entries: list[dict], bindings: list[dict]) -> dict:
    document = source_record(entries)["document"]
    for binding in bindings:
        ref = {"$preset": binding["name"], "id": binding["block_id"]}
        if binding.get("pinned_revision") is not None:
            ref["version"] = binding["pinned_revision"]
        if binding["insertion_mode"] == "append":
            document.setdefault("$presets", []).append(ref)
        else:
            pointer = named_pointer(entries, binding["target_pointer"])
            _put_reference(document, pointer_tokens(pointer), binding, ref)
    return document


def _markers(value, path: tuple = ()):
    if isinstance(value, dict):
        if "$preset" in value:
            yield path, json.dumps(value, sort_keys=True)
            return
        for key, child in value.items():
            if key in {"$merge", "$presets"}:
                yield (*path, key), json.dumps(child, sort_keys=True)
            else:
                yield from _markers(child, (*path, key))
    elif isinstance(value, list):
        for index, child in enumerate(value):
            yield from _markers(child, (*path, index))


def _restore_slot(document: dict, original: dict, path: tuple) -> None:
    # Paths come from the server projection, including concrete SNI names and list indices.
    parent, prior = document, original
    for part in path[:-1]:
        parent, prior = parent[part], prior[part]
    key = path[-1]
    exists = key < len(prior) if isinstance(prior, list) else key in prior
    if exists:
        parent[key] = prior[key]
    else:
        parent.pop(key)


def apply_source(entries: list[dict], edited: dict, bindings: list[dict]) -> list[dict]:
    """Preserve original slot values behind references, including after a later detach."""
    expected = dict(_markers(referenced_source(entries, bindings)))
    if dict(_markers(edited)) != expected:
        raise ValueError("JSON preset references must match the current bindings")
    record = source_record(entries)
    document = deepcopy(edited)
    for path in expected:
        _restore_slot(document, record["document"], path)
    record["document"] = document
    try:
        updated = project_record(record)
        if source_record(updated)["document"] == document:
            return updated
    except (KeyError, TypeError, IndexError, ValueError):
        pass
    return import_document(document)
