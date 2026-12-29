"""Safe typed matching rules for native BlazeCore listener routing.

Final actions may reject traffic or select an existing route. Imported mask rules,
automatic Anti-DPI and unknown condition structures remain untouched.
The browser receives rule types and counts, never private match values.
"""

import json
from copy import deepcopy
from dataclasses import dataclass
from ipaddress import ip_network
from typing import Any

_MATCH_KINDS = {"ip_cidr", "domain_keyword", "domain", "domain_suffix", "subdomains"}
_COMPOSITE_KINDS = {"all", "any", "not"}


def blocked_fallback() -> dict:
    return {"conditions": {"any_destination": True}, "action": "block"}


def _simple_native_action(rule: dict) -> bool:
    action = rule.get("action")
    if action not in {"allow", "block"}:
        return False
    if action == "block":
        return "client_chain" not in rule
    chain = rule.get("client_chain")
    return isinstance(chain, str) and bool(chain) or chain == {"protocol": {"type": "direct"}}


def _simple_native_rule(rule: Any) -> bool:
    if not isinstance(rule, dict) or set(rule) - {"conditions", "action", "client_chain", "no_resolve"}:
        return False
    if "no_resolve" in rule and type(rule["no_resolve"]) is not bool:
        return False
    conditions = rule.get("conditions")
    if not isinstance(conditions, dict) or len(conditions) != 1 or not _simple_native_action(rule):
        return False
    key, matches = next(iter(conditions.items()))
    if key == "any_destination":
        return matches is True
    try:
        if key in _COMPOSITE_KINDS:
            _condition(conditions)
        else:
            _match_values(key, matches)
    except ValueError:
        return False
    return True


def _editable_rules(entry: dict, group_names: set[str]) -> bool:
    rules = entry.get("rules")
    return (isinstance(rules, list) and len(rules) >= 1
            and all(_simple_native_rule(rule) for rule in rules)
            and all(rule.get("client_chain") in group_names
                    if isinstance(rule.get("client_chain"), str) else True for rule in rules)
            and all("any_destination" not in rule["conditions"] for rule in rules[:-1])
            and rules[-1]["conditions"] == {"any_destination": True}
            and rules[-1]["action"] in {"allow", "block"})


def _editable_shared_item(rule: Any) -> bool:
    if isinstance(rule, str):
        return True
    if not isinstance(rule, dict) or set(rule) - {"match", "action", "no_resolve"}:
        return False
    if "no_resolve" in rule and type(rule["no_resolve"]) is not bool:
        return False
    action = rule.get("action")
    if action != {"type": "reject"} and not (
        isinstance(action, dict) and set(action) == {"type", "target"}
        and action["type"] == "route" and isinstance(action["target"], str)
    ):
        return False
    try:
        _condition(rule.get("match"))
    except ValueError:
        return False
    return True


def editable_shared_rule_owner(scope, obj):
    if not isinstance(obj, dict):
        return False
    if scope == "rule_sets" and (set(obj) != {"type", "rules"} or obj["type"] != "rules"):
        return False
    if scope == "routing" and (set(obj) - {"rules", "default"} or "default" not in obj):
        return False
    rows = obj.get("rules", [])
    return isinstance(rows, list) and all(_editable_shared_item(row) for row in rows)


def _document_sections(entries: list[dict]) -> dict:
    return next((e["document_sections"] for e in entries if "document_sections" in e), {})


def _group_names(entries: list[dict]) -> set[str]:
    group_names = {"direct"} | {
        item["client_group"] for item in entries
        if isinstance(item, dict) and isinstance(item.get("client_group"), str)
    }
    group_names.update(next((e["document_sections"].get("chains", {}) for e in entries if "document_sections" in e), {}))
    return group_names


def _inbound_rule_row(index: int, rule: dict, total: int) -> dict:
    key, values = next(iter(rule["conditions"].items()))
    chain = rule.get("client_chain")
    destination = "DIRECT" if rule["action"] == "allow" else None
    if isinstance(chain, str) and chain != "direct":
        destination = chain
    return {
        "index": index,
        "kind": key,
        "count": len(values) if isinstance(values, list) else 0,
        "action": rule["action"],
        "destination": destination,
        "removable": index < total - 1,
        "no_resolve": rule.get("no_resolve", False),
    }


def _inbound_rule_summary(entry: dict, group_names: set[str]) -> dict:
    editable = _editable_rules(entry, group_names)
    rules = entry.get("rules")
    return {
        "name": entry["name"],
        "editable": editable,
        "rule_count": len(rules) if isinstance(rules, list) else 0,
        "rules": [_inbound_rule_row(i, rule, len(rules)) for i, rule in enumerate(rules)] if editable else [],
    }


def _shared_rule_row(index: int, rule: Any) -> dict:
    if isinstance(rule, str):
        return {"index": index, "kind": "reference", "reference": rule,
                "removable": True, "count": 0, "destination": None, "action": "allow"}
    predicate = rule["match"]
    key, values = (next(iter(predicate.items())) if isinstance(predicate, dict)
                   and len(predicate) == 1 else ("custom", []))
    target = rule["action"].get("target")
    simple = key in _MATCH_KINDS | _COMPOSITE_KINDS and not ({"anti_dpi", "anti_dpi_auto"} & rule.keys())
    return {"index": index, "kind": key if simple else "custom",
            "count": len(values) if isinstance(values, list) else 1,
            "action": "allow" if target else "block", "removable": True,
            "destination": "DIRECT" if target == "direct" else target,
            "no_resolve": rule.get("no_resolve", False)}


def _shared_rule_summary(scope: str, name: str, obj: Any) -> dict:
    editable = editable_shared_rule_owner(scope, obj)
    rules = obj.get("rules") if isinstance(obj, dict) else None
    return {"scope": scope, "name": name, "editable": editable,
            "rule_count": len(rules) if isinstance(rules, list) else 0,
            "rules": [_shared_rule_row(i, rule) for i, rule in enumerate(rules or [])] if editable else []}


def public_native_rule_summaries(entries: list[dict]) -> list[dict]:
    group_names = _group_names(entries)
    result = [
        _inbound_rule_summary(entry, group_names)
        for entry in entries
        if isinstance(entry, dict) and isinstance(entry.get("name"), str)
        and isinstance(entry.get("protocol"), dict)
    ]
    sections = _document_sections(entries)
    result.extend(
        _shared_rule_summary(scope, name, obj)
        for scope in ("routing", "rule_sets") for name, obj in sections.get(scope, {}).items()
    )
    return result


def _validate_match_value(kind: str, value: str) -> None:
    if not isinstance(value, str) or not 1 <= len(value) <= 128:
        raise ValueError("Native routing match must be 1–128 characters")
    if kind == "ip_cidr":
        try:
            cidr = ip_network(value, strict=True)
        except ValueError:
            raise ValueError("Native rule requires canonical CIDR prefixes") from None
        if str(cidr) != value:
            raise ValueError("Native rule requires canonical CIDR prefixes")
    elif value != value.strip() or any(
        not (char.isascii() and (char.isalnum() or char in "-._")) for char in value
    ):
        raise ValueError("Domain keyword must contain only simple DNS characters")


def _match_values(kind: str, values: list[str]) -> list[str]:
    if kind not in _MATCH_KINDS or not isinstance(values, list) or any(type(value) is not str for value in values):
        raise ValueError("Unsupported native routing condition")
    if not 1 <= len(values) <= 16 or len(set(values)) != len(values):
        raise ValueError("Native rule needs 1–16 distinct matches")
    for value in values:
        _validate_match_value(kind, value)
    return list(values)


def _native_rule_target(action: str | None, destination: str | None,
                        groups: set[str]) -> dict:
    if action == "block":
        if destination is not None:
            raise ValueError("Blocked traffic must not have a routing destination")
        return {"action": "block"}
    if action != "allow":
        raise ValueError("Unsupported native rule action")
    if destination == "DIRECT":
        chain: dict | str = {"protocol": {"type": "direct"}}
    elif isinstance(destination, str) and destination in groups:
        chain = destination
    else:
        raise ValueError("Allowed native route requires an existing group or DIRECT")
    return {"action": "allow", "client_chain": chain}


def _condition(predicate, depth=0):
    if depth > 8 or not isinstance(predicate, dict) or len(predicate) != 1:
        raise ValueError("Invalid nested condition")
    key, value = next(iter(predicate.items()))
    if key in ("all", "any"):
        if not isinstance(value, list) or not 1 <= len(value) <= 16:
            raise ValueError("Expected 1 to 16 predicates")
        return {key: [_condition(v, depth + 1) for v in value]}
    if key == "not":
        return {"not": _condition(value, depth + 1)}
    return {key: _match_values(key, value)}


def _native_rule_replacement(
    kind: str | None, values: list[str] | None, action: str | None,
    destination: str | None, groups: set[str], no_resolve: bool | None,
) -> dict:
    if kind in ("all", "any", "not"):
        if not values or len(values) != 1 or len(values[0]) > 4096:
            raise ValueError("Expected a single condition tree")
        try:
            conditions = _condition({kind: json.loads(values[0])})
        except RecursionError as exc:
            raise ValueError("Invalid condition depth") from exc
    else:
        conditions = {kind: _match_values(kind, values)}
    rule = {"conditions": conditions,
            **_native_rule_target(action, destination, groups)}
    if no_resolve is not None:
        if type(no_resolve) is not bool:
            raise ValueError("Native no_resolve must be a boolean")
        rule["no_resolve"] = no_resolve
    return rule


def _reference_target_is_editable(sections, reference):
    sets, policies = sections.get("rule_sets", {}), sections.get("routing", {})
    if not isinstance(reference, str) or reference not in sets:
        return False
    pending, visited = [reference], set()
    while pending:
        current = pending.pop()
        if current in visited:
            continue
        visited.add(current)
        scope = "rule_sets" if current in sets else "routing"
        body = sets[current] if current in sets else policies.get(current)
        if not editable_shared_rule_owner(scope, body):
            return False
        pending.extend(row for row in body.get("rules", []) if isinstance(row, str))
    return True


def _set_rule_reference(result, sections, rules, name, operation, index, reference):
    from app.core_configs_catalog.domain.policies import validate_policies

    if reference == name or not _reference_target_is_editable(sections, reference):
        raise ValueError("Choose an existing, editable inline rule set without opaque dependencies")
    if operation == "native_rule_insert_reference":
        if type(index) is not int or not 0 <= index <= len(rules) or len(rules) >= 64:
            raise ValueError("Invalid rule insertion position")
        rules.insert(index, reference)
    else:
        if type(index) is not int or not 0 <= index < len(rules) or not isinstance(rules[index], str):
            raise ValueError("Only a reference can be replaced")
        rules[index] = reference
    validate_policies(result)  # Reject indirect reference cycles before the draft can be staged.
    return result


@dataclass(frozen=True)
class _RuleChange:
    operation: str
    index: int | None
    to_index: int | None
    kind: str | None
    values: list[str] | None
    action: str | None
    destination: str | None
    no_resolve: bool | None
    reference: str | None

    def replacement(self, groups: set[str], no_resolve: bool | None) -> dict:
        return _native_rule_replacement(self.kind, self.values, self.action, self.destination, groups, no_resolve)

    def has_edit_fields(self) -> bool:
        return any(item is not None for item in (self.kind, self.values, self.action, self.destination, self.no_resolve))


def _ordinary_rule_index(index: int | None, count: int) -> bool:
    return type(index) is int and 0 <= index < count


def _editable_shared_rules(sections: dict, scope: str, name: str) -> list:
    if scope not in ("routing", "rule_sets") or name not in sections.get(scope, {}):
        raise ValueError("Unknown rule owner")
    owner = sections[scope][name]
    if not editable_shared_rule_owner(scope, owner):
        raise ValueError("Protected shared rule body")
    return owner.setdefault("rules", [])


def _select_shared_row(rules: list, change: _RuleChange) -> dict:
    if change.operation == "native_rule_add":
        if len(rules) >= 64:
            raise ValueError("Maximum rule count reached")
        rule = {}
        rules.append(rule)
        return rule
    rule = rules[change.index]
    if not isinstance(rule, dict) or {"anti_dpi", "anti_dpi_auto"} & rule.keys():
        raise ValueError("Protected rule")
    return rule


def _edit_shared_rule(rules: list, change: _RuleChange, targets: set[str]) -> None:
    _native_rule_target(change.action, change.destination, targets)
    target = "direct" if change.destination == "DIRECT" else change.destination
    native = {"type": "reject"} if change.action == "block" else {"type": "route", "target": target}
    rule = _select_shared_row(rules, change)
    if change.operation != "native_rule_retarget":
        replacement = change.replacement(targets, change.no_resolve)
        rule["match"] = replacement["conditions"]
    rule["action"] = native
    if change.no_resolve is not None:
        rule["no_resolve"] = change.no_resolve


def _edit_shared(entries: list[dict], scope: str, name: str, change: _RuleChange) -> list[dict]:
    result = deepcopy(entries)
    sections = _document_sections(result)
    rules = _editable_shared_rules(sections, scope, name)
    operation, index, to_index = change.operation, change.index, change.to_index
    if operation in ("native_rule_insert_reference", "native_rule_replace_reference"):
        return _set_rule_reference(result, sections, rules, name, operation, index, change.reference)
    if operation != "native_rule_add" and not _ordinary_rule_index(index, len(rules)):
        raise ValueError("Unknown rule")
    if operation == "native_rule_move":
        if not _ordinary_rule_index(to_index, len(rules)):
            raise ValueError("Invalid rule position")
        rules.insert(to_index, rules.pop(index))
    elif operation == "native_rule_remove":
        rules.pop(index)
    elif operation in ("native_rule_add", "native_rule_replace", "native_rule_retarget"):
        targets = {e["client_group"] for e in entries if "client_group" in e} | set(sections.get("chains", {}))
        _edit_shared_rule(rules, change, targets)
    else:
        raise ValueError("Unsupported shared rule change")
    return result


def _add_inbound_rule(rules: list, change: _RuleChange, groups: set[str]) -> list:
    if len(rules) >= 64 or change.index is not None or change.to_index is not None:
        raise ValueError("Native rule count or insertion position is invalid")
    return [*rules[:-1], change.replacement(groups, change.no_resolve), rules[-1]]


def _replace_inbound_rule(rules: list, change: _RuleChange, groups: set[str]) -> list:
    index = change.index
    if not _ordinary_rule_index(index, len(rules) - 1) or change.to_index is not None:
        raise ValueError("Cannot replace the final fallback or an unknown native rule")
    # Omitting the flag preserves the value held by the native graph.
    flag = rules[index].get("no_resolve") if change.no_resolve is None else change.no_resolve
    next_rules = list(rules)
    next_rules[index] = change.replacement(groups, flag)
    return next_rules


def _retarget_inbound_rule(rules: list, change: _RuleChange, groups: set[str]) -> list:
    index = change.index
    if (not _ordinary_rule_index(index, len(rules) - 1) or change.to_index is not None
            or change.kind is not None or change.values is not None):
        raise ValueError("Cannot re-target the fallback or change hidden conditions")
    target = _native_rule_target(change.action, change.destination, groups)
    next_rules = deepcopy(rules)
    row = next_rules[index]
    row["action"] = target["action"]
    if "client_chain" in target:
        row["client_chain"] = target["client_chain"]
    else:
        row.pop("client_chain", None)
    if change.no_resolve is not None:
        if type(change.no_resolve) is not bool:
            raise ValueError("Native no_resolve must be a boolean")
        row["no_resolve"] = change.no_resolve
    return next_rules


def _move_inbound_rule(rules: list, change: _RuleChange, _groups: set[str]) -> list:
    count = len(rules) - 1
    if (not _ordinary_rule_index(change.index, count) or not _ordinary_rule_index(change.to_index, count)
            or change.has_edit_fields()):
        raise ValueError("Cannot move the final fallback or modify rule contents")
    next_rules = list(rules)
    item = next_rules.pop(change.index)
    next_rules.insert(change.to_index, item)
    return next_rules


def _edit_inbound_fallback(rules: list, change: _RuleChange, groups: set[str]) -> list:
    if (change.index is not None or change.to_index is not None or
            any(item is not None for item in (change.kind, change.values, change.action, change.no_resolve))):
        raise ValueError("Only a supported fallback destination may change")
    next_rules = deepcopy(rules)
    next_rules[-1].pop("client_chain", None)
    action = "block" if change.destination is None else "allow"
    next_rules[-1].update(_native_rule_target(action, change.destination, groups))
    return next_rules


def _remove_inbound_rule(rules: list, change: _RuleChange, _groups: set[str]) -> list:
    index = change.index
    if not _ordinary_rule_index(index, len(rules) - 1) or change.to_index is not None or change.has_edit_fields():
        raise ValueError("Cannot remove the final fallback or an unknown native rule")
    return [*rules[:index], *rules[index + 1:]]


_INBOUND_RULE_CHANGES = {
    "native_rule_add": _add_inbound_rule,
    "native_rule_replace": _replace_inbound_rule,
    "native_rule_retarget": _retarget_inbound_rule,
    "native_rule_move": _move_inbound_rule,
    "native_rule_fallback": _edit_inbound_fallback,
    "native_rule_remove": _remove_inbound_rule,
}


def _matching_inbound(entries: list[dict], name: str, groups: set[str]) -> int:
    matches = [
        i for i, entry in enumerate(entries)
        if isinstance(entry, dict) and entry.get("name") == name and isinstance(entry.get("protocol"), dict)
    ]
    if len(matches) != 1 or not _editable_rules(entries[matches[0]], groups):
        raise ValueError("Native listener has unsupported or ambiguous routing rules")
    return matches[0]


def change_native_routing_rule(
    entries: list[dict], *, operation: str, name: str, scope: str = "inbounds",
    index: int | None = None, to_index: int | None = None,
    kind: str | None = None, values: list[str] | None = None,
    action: str | None = None, destination: str | None = None,
    no_resolve: bool | None = None, reference: str | None = None,
) -> list[dict]:
    """Make one typed rule change while retaining unrelated encrypted fields."""
    change = _RuleChange(operation, index, to_index, kind, values, action, destination, no_resolve, reference)
    if scope != "inbounds":
        return _edit_shared(entries, scope, name, change)
    groups = _group_names(entries)
    inbound = _matching_inbound(entries, name, groups)
    handler = _INBOUND_RULE_CHANGES.get(operation) if isinstance(operation, str) else None
    if handler is None:
        raise ValueError("Unsupported native routing rule operation")
    next_rules = handler(entries[inbound]["rules"], change, groups)
    changed = deepcopy(entries)
    changed[inbound]["rules"] = next_rules
    return changed
