"""Pure typed rewrite of stable routing references and entry identifiers."""

from .owner_pointer import entry_pointer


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


def _retarget_policy(policy, old, new) -> None:
    actions = [item["action"] for item in policy.get("rules", []) if isinstance(item, dict)]
    for action in [policy.get("default", {}), *actions]:
        if action.get("target") == old:
            action["target"] = new


def _retarget_entry(entry, old, new) -> None:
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
            _retarget_policy(policy, old, new)


def rename_entry(entries, kind, old, new):
    key = "name" if kind == "listener" else "client_group"
    matches = [e for e in entries if e.get(key) == old]
    if len(matches) != 1 or old == new or new in {"direct", "allow-all-direct", "block-all"}:
        raise ValueError("Invalid rename")
    target = matches[0]
    prefix = entry_pointer(target)
    target[key] = new
    if kind == "group":
        for entry in entries:
            _retarget_entry(entry, old, new)
    return prefix, entry_pointer(target)
