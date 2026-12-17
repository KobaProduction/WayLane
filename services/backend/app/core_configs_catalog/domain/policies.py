"""Routing policy graph constraints and secret-free inventories."""

from collections.abc import Callable
from copy import deepcopy

from app.core_configs_catalog.domain.routing_rules import editable_shared_rule_owner


def _sections(entries):
    return next((e["document_sections"] for e in entries if "document_sections" in e), {})


def _references(definition):
    return {r for r in definition.get("rules", []) if isinstance(r, str)}


_NATIVE_POLICIES = {"allow-all-direct", "block-all"}


def _validate_listener_references(entries, policies):
    for entry in entries:
        if "routing" in entry and ("rules" in entry or entry["routing"] not in policies.keys() | _NATIVE_POLICIES):
            raise ValueError("Missing or ambiguous listener policy")


def _validate_policy_header(name, value, *, is_policy: bool, is_set: bool) -> None:
    if not name or name.startswith("waylane-") or len(name) > 128 or not isinstance(value, dict):
        raise ValueError("Invalid policy name")
    if is_set and (value.get("type") != "rules" or set(value) != {"type", "rules"}):
        raise ValueError("Only inline rule sets are supported")
    if is_policy and (set(value) - {"rules", "default"} or "default" not in value):
        raise ValueError("Missing default action")


def _validate_policy_binding(rule):
    from app.core_configs_catalog.domain.anti_dpi import is_managed_automatic_rule

    if rule["action"] != {"type": "route", "target": "direct"}:
        raise ValueError("Anti-DPI requires DIRECT")
    if "anti_dpi" in rule and not isinstance(rule["anti_dpi"], str):
        raise ValueError("Invalid profile name")
    if "anti_dpi_auto" in rule and (len(rule) != 3 or not is_managed_automatic_rule({
        "conditions": rule["match"], "client_chain": "direct", "action": "allow",
        "anti_dpi_auto": rule["anti_dpi_auto"],
    })):
        raise ValueError("Invalid automatic binding")


def _validate_policy_rule(rule):
    if isinstance(rule, str):
        return
    if (not isinstance(rule, dict) or set(rule) - {"action", "match", "anti_dpi", "anti_dpi_auto", "no_resolve"}
            or "match" not in rule or "action" not in rule):
        raise ValueError("Invalid policy rule")
    if "anti_dpi" in rule or "anti_dpi_auto" in rule:
        _validate_policy_binding(rule)


def _validate_policy_actions(value, *, is_policy: bool, targets: set) -> None:
    rules = value.get("rules", [])
    if not isinstance(rules, list) or len(rules) > 64:
        raise ValueError("Invalid policy rules")
    for rule in rules:
        _validate_policy_rule(rule)
    actions = [r["action"] for r in rules if isinstance(r, dict)]
    if is_policy:
        actions.append(value["default"])
    for action in actions:
        if action != {"type": "reject"} and not (
            isinstance(action, dict) and set(action) == {"type", "target"} and action["type"] == "route"
            and isinstance(action["target"], str) and action["target"] in targets
        ):
            raise ValueError("Unknown policy target")


def _visit_policy(name, path, objects, visited) -> None:
    if name in _NATIVE_POLICIES or name in visited:
        return
    if name in path or name not in objects:
        raise ValueError("Missing or circular rule reference")
    for child in _references(objects[name]):
        _visit_policy(child, path | {name}, objects, visited)
    visited.add(name)


def validate_policies(entries):
    sections = _sections(entries)
    policies, sets = sections.get("routing", {}), sections.get("rule_sets", {})
    targets = {"direct", *sections.get("chains", {}), *(e["client_group"] for e in entries if "client_group" in e)}
    if (policies.keys() & sets.keys() or (policies.keys() | sets.keys()) & _NATIVE_POLICIES
            or len(policies) + len(sets) > 64):
        raise ValueError("Duplicate or reserved routing policy")
    objects = {**policies, **sets}
    _validate_listener_references(entries, policies)
    for name, value in objects.items():
        _validate_policy_header(name, value, is_policy=name in policies, is_set=name in sets)
        _validate_policy_actions(value, is_policy=name in policies, targets=targets)
    visited = set()
    for name in objects:
        _visit_policy(name, set(), objects, visited)


def inventory(entries):
    sections = _sections(entries)
    result = []
    objects = {**sections.get("routing", {}), **sections.get("rule_sets", {})}
    for name, obj in objects.items():
        rules = obj.get("rules", [])
        result.append({"name": name, "section": "routing" if "default" in obj else "rule_sets",
                       "body_editable": editable_shared_rule_owner("routing" if "default" in obj else "rule_sets", obj),
                       "count": len(rules), "references": [v for v in rules if isinstance(v, str)],
                       "used_by": [e["name"] for e in entries if e.get("routing") == name] +
                                  [k for k, v in objects.items() if name in _references(v)],
                       "target": obj.get("default", {}).get("target")})
    return result


def _unlink_listener(entries, name) -> None:
    entry = next((e for e in entries if e.get("name") == name), None)
    if not entry or not entry.get("routing"):
        raise ValueError("Listener has no shared policy")
    if name in _sections(entries).get("routing", {}):
        raise ValueError("Rename the listener before detaching its same-name policy")
    del entry["routing"]
    entry["rules"] = [{"conditions": {"any_destination": True}, "action": "block"}]


def _link_listener(entries, name, listener_name) -> None:
    entry = next((e for e in entries if e.get("name") == listener_name), None)
    if entry is None or ("rules" in entry and (len(entry["rules"]) != 1
            or entry["rules"][0].get("conditions") != {"any_destination": True}
            or set(entry["rules"][0]) - {"action", "conditions", "client_chain"})):
        raise ValueError("Cannot replace custom listener rules")
    entry.pop("rules", None)
    entry["routing"] = name


def _policy_collection(entries, section):
    holder = next((e for e in entries if "document_sections" in e), None)
    if holder is None:
        holder = {"document_sections": {}}
        entries.append(holder)
    return holder, holder["document_sections"].setdefault(section, {})


def _remove_policy(entries, holder, section, groups, name) -> None:
    if name not in groups or any(x["used_by"] for x in inventory(entries) if x["name"] == name):
        raise ValueError("Policy is in use")
    if section == "rule_sets" and not editable_shared_rule_owner(section, groups[name]):
        raise ValueError("Protected shared rule body")
    del groups[name]
    if not groups:
        del holder["document_sections"][section]
    if not holder["document_sections"]:
        entries.remove(holder)


def _copy_policy(entries, section, groups, name, listener_name, source_record_from_entries) -> None:
    listener = next((e for e in entries if e.get("name") == listener_name), None)
    if not listener or not listener.get("rules") or name in groups:
        raise ValueError("Choose a listener with local rules")
    doc = source_record_from_entries([listener])["document"]
    if doc.get("groups"):
        raise ValueError("Inline chains require a named outbound")
    policy = doc["routing"][listener["name"]]
    groups[name] = policy if section == "routing" else {"type": "rules", "rules": policy["rules"]}


def _update_policy(section, groups, change) -> None:
    if section != "routing":
        raise ValueError("Select a policy")
    obj = groups.setdefault(change["name"], {"rules": []})
    target = change.get("target")
    obj["default"] = {"type": "route", "target": target} if target else {"type": "reject"}
    if change.get("references") is not None:
        if any(not isinstance(rule, str) for rule in obj.get("rules", [])):
            raise ValueError("Cannot replace inline rules")
        obj["rules"] = change["references"]


def edit_policy(entries: list[dict], change: dict, *,
                source_record_from_entries: Callable[[list[dict]], dict]) -> list[dict]:
    result = deepcopy(entries)
    name = change["name"]
    op, section = change["operation"], change["section"]
    if op == "policy_unlink":
        _unlink_listener(result, name)
    elif op == "policy_link":
        _link_listener(result, name, change.get("listener"))
    else:
        holder, groups = _policy_collection(result, section)
        if op == "policy_create_set":
            if section != "rule_sets" or name in groups:
                raise ValueError("Invalid rule set")
            groups[name] = {"type": "rules", "rules": []}
        elif op == "policy_remove":
            _remove_policy(result, holder, section, groups, name)
        elif op == "policy_copy":
            _copy_policy(result, section, groups, name, change.get("listener"), source_record_from_entries)
        else:
            _update_policy(section, groups, change)
    return result
