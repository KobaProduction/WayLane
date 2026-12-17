"""Safe typed matching rules for native BlazeCore listener routing.

Final actions may reject traffic or select an existing route. Imported mask rules,
automatic Anti-DPI and unknown condition structures remain untouched.
The browser receives rule types and counts, never private match values.
"""

import json
from copy import deepcopy
from ipaddress import ip_network
from typing import Any


def _simple_native_rule(rule: Any) -> bool:
    if not isinstance(rule, dict) or set(rule) - {"conditions", "action", "client_chain", "no_resolve"}:
        return False
    if "no_resolve" in rule and type(rule["no_resolve"]) is not bool:
        return False
    conditions = rule.get("conditions")
    if not isinstance(conditions, dict) or len(conditions) != 1:
        return False
    action = rule.get("action")
    if action not in {"allow", "block"}:
        return False
    if action == "block":
        if "client_chain" in rule:
            return False
    else:
        chain = rule.get("client_chain")
        if not (isinstance(chain, str) and bool(chain)
                or chain == {"protocol": {"type": "direct"}}):
            return False
    key, matches = next(iter(conditions.items()))
    if key == "any_destination":
        return matches is True
    if key in {"all", "any", "not"}:
        try:
            _condition(conditions)
            return True
        except ValueError:
            return False
    if key not in {"ip_cidr", "domain_keyword", "domain", "domain_suffix", "subdomains"}:
        return False
    try:
        _match_values(key, matches)
        return True
    except ValueError:
        return False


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


def public_native_rule_summaries(entries: list[dict]) -> list[dict]:
    group_names = {"direct"} | {
        item["client_group"] for item in entries
        if isinstance(item, dict) and isinstance(item.get("client_group"), str)
    }
    group_names.update(next((e["document_sections"].get("chains", {}) for e in entries if "document_sections" in e), {}))
    result = []
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("name"), str):
            continue
        if not isinstance(entry.get("protocol"), dict):
            continue
        editable = _editable_rules(entry, group_names)
        rules = entry.get("rules")
        summary = []
        if editable:
            for index, rule in enumerate(rules):
                key, values = next(iter(rule["conditions"].items()))
                chain = rule.get("client_chain")
                summary.append({
                    "index": index,
                    "kind": key,
                    "count": len(values) if isinstance(values, list) else 0,
                    "action": rule["action"],
                    "destination": chain if isinstance(chain, str) and chain != "direct" else
                                   "DIRECT" if rule["action"] == "allow" else None,
                    "removable": index < len(rules) - 1,
                    "no_resolve": rule.get("no_resolve", False),
                })
        result.append({
            "name": entry["name"],
            "editable": editable,
            "rule_count": len(rules) if isinstance(rules, list) else 0,
            "rules": summary,
        })
    sections = next((e["document_sections"] for e in entries if "document_sections" in e), {})
    for scope in ("routing", "rule_sets"):
        for name, obj in sections.get(scope, {}).items():
            if not editable_shared_rule_owner(scope, obj):
                rows = obj.get("rules") if isinstance(obj, dict) else None
                result.append({"scope": scope, "name": name, "editable": False,
                               "rule_count": len(rows) if isinstance(rows, list) else 0, "rules": []})
                continue
            rules = obj.get("rules", [])
            items = []
            for index, rule in enumerate(rules):
                if isinstance(rule, str):
                    items.append({"index": index, "kind": "reference", "reference": rule,
                                  "removable": True, "count": 0, "destination": None, "action": "allow"})
                    continue
                predicate = rule["match"]
                key, values = (next(iter(predicate.items())) if isinstance(predicate, dict)
                               and len(predicate) == 1 else ("custom", []))
                action = rule["action"]
                target = action.get("target")
                simple = key in {"all", "any", "not", "domain", "domain_keyword", "domain_suffix",
                                 "ip_cidr", "subdomains"} and not ({"anti_dpi", "anti_dpi_auto"} & rule.keys())
                items.append({"index": index, "kind": key if simple else "custom",
                              "count": len(values) if isinstance(values, list) else 1,
                              "action": "allow" if target else "block", "removable": True,
                              "destination": "DIRECT" if target == "direct" else target,
                              "no_resolve": rule.get("no_resolve", False)})
            result.append({"scope": scope, "name": name, "editable": True,
                           "rule_count": len(rules), "rules": items})
    return result


def _match_values(kind: str, values: list[str]) -> list[str]:
    if (kind not in {"ip_cidr", "domain_keyword", "domain", "domain_suffix", "subdomains"} or not isinstance(values, list)
            or any(type(value) is not str for value in values)):
        raise ValueError("Unsupported native routing condition")
    if not 1 <= len(values) <= 16 or len(set(values)) != len(values):
        raise ValueError("Native rule needs 1–16 distinct matches")
    result = []
    for value in values:
        if not isinstance(value, str) or not 1 <= len(value) <= 128:
            raise ValueError("Native routing match must be 1–128 characters")
        if kind == "ip_cidr":
            try:
                cidr = ip_network(value, strict=True)
            except ValueError:
                raise ValueError("Native rule requires canonical CIDR prefixes") from None
            if str(cidr) != value:
                raise ValueError("Native rule requires canonical CIDR prefixes")
        else:
            if (value != value.strip() or any(not (
                char.isascii() and (char.isalnum() or char in "-._")
            ) for char in value)):
                raise ValueError("Domain keyword must contain only simple DNS characters")
        result.append(value)
    return result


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
    from app.core_configs_catalog.policies import validate_policies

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


def _edit_shared(entries, scope, name, operation, index, to_index, kind, values, action, destination, no_resolve, reference):
    result = deepcopy(entries)
    sections = next((e["document_sections"] for e in result if "document_sections" in e), {})
    if scope not in ("routing", "rule_sets") or name not in sections.get(scope, {}):
        raise ValueError("Unknown rule owner")
    owner = sections[scope][name]
    if not editable_shared_rule_owner(scope, owner):
        raise ValueError("Protected shared rule body")
    rules = owner.setdefault("rules", [])
    if operation in ("native_rule_insert_reference", "native_rule_replace_reference"):
        return _set_rule_reference(result, sections, rules, name, operation, index, reference)
    if operation != "native_rule_add" and (type(index) is not int or not 0 <= index < len(rules)):
        raise ValueError("Unknown rule")
    if operation == "native_rule_move":
        if type(to_index) is not int or not 0 <= to_index < len(rules):
            raise ValueError("Invalid rule position")
        rules.insert(to_index, rules.pop(index))
    elif operation == "native_rule_remove":
        rules.pop(index)
    elif operation in ("native_rule_add", "native_rule_replace", "native_rule_retarget"):
        targets = {e["client_group"] for e in entries if "client_group" in e} | set(sections.get("chains", {}))
        _native_rule_target(action, destination, targets)
        native = ({"type": "reject"} if action == "block" else
                  {"type": "route", "target": "direct" if destination == "DIRECT" else destination})
        if operation == "native_rule_add":
            if len(rules) >= 64:
                raise ValueError("Maximum rule count reached")
            rule = {}
            rules.append(rule)
        else:
            rule = rules[index]
            if not isinstance(rule, dict) or {"anti_dpi", "anti_dpi_auto"} & rule.keys():
                raise ValueError("Protected rule")
        if operation != "native_rule_retarget":
            change = _native_rule_replacement(kind, values, action, destination, targets, no_resolve)
            rule["match"] = change["conditions"]
        rule["action"] = native
        if no_resolve is not None:
            rule["no_resolve"] = no_resolve
    else:
        raise ValueError("Unsupported shared rule change")
    return result


def change_native_routing_rule(
    entries: list[dict], *, operation: str, name: str, scope: str = "inbounds",
    index: int | None = None, to_index: int | None = None,
    kind: str | None = None, values: list[str] | None = None,
    action: str | None = None, destination: str | None = None,
    no_resolve: bool | None = None, reference: str | None = None,
) -> list[dict]:
    """Make one typed rule change while retaining all unrelated encrypted native fields.

    The browser never supplies the original match values. Re-targeting keeps
    them sealed, replacement requires a complete new condition list, and
    reordering preserves entire native objects. The final fallback is immutable.
    """
    if scope != "inbounds":
        return _edit_shared(entries, scope, name, operation, index, to_index, kind, values,
                            action, destination, no_resolve, reference)
    matches = [
        i for i, entry in enumerate(entries)
        if isinstance(entry, dict) and entry.get("name") == name
        and isinstance(entry.get("protocol"), dict)
    ]
    group_names = {"direct"} | {
        item["client_group"] for item in entries
        if isinstance(item, dict) and isinstance(item.get("client_group"), str)
    }
    group_names.update(next((e["document_sections"].get("chains", {}) for e in entries if "document_sections" in e), {}))
    if len(matches) != 1 or not _editable_rules(entries[matches[0]], group_names):
        raise ValueError("Native listener has unsupported or ambiguous routing rules")
    rules = entries[matches[0]]["rules"]
    existing = type(index) is int and 0 <= index < len(rules) - 1
    if operation == "native_rule_add":
        if len(rules) >= 64 or index is not None or to_index is not None:
            raise ValueError("Native rule count or insertion position is invalid")
        rule = _native_rule_replacement(kind, values, action, destination, group_names, no_resolve)
        next_rules = [*rules[:-1], rule, rules[-1]]
    elif operation == "native_rule_replace":
        if not existing or to_index is not None:
            raise ValueError("Cannot replace the final fallback or an unknown native rule")
        # A missing optional flag preserves the value held by the native graph.
        flag = rules[index].get("no_resolve") if no_resolve is None else no_resolve
        replacement = _native_rule_replacement(kind, values, action, destination, group_names, flag)
        next_rules = [*rules]
        next_rules[index] = replacement
    elif operation == "native_rule_retarget":
        if (not existing or to_index is not None or
                kind is not None or values is not None):
            raise ValueError("Cannot re-target the fallback or change hidden conditions")
        target = _native_rule_target(action, destination, group_names)
        next_rules = deepcopy(rules)
        next_rules[index]["action"] = target["action"]
        if "client_chain" in target:
            next_rules[index]["client_chain"] = target["client_chain"]
        else:
            next_rules[index].pop("client_chain", None)
        if no_resolve is not None:
            if type(no_resolve) is not bool:
                raise ValueError("Native no_resolve must be a boolean")
            next_rules[index]["no_resolve"] = no_resolve
    elif operation == "native_rule_move":
        if (not existing or type(to_index) is not int or
                not 0 <= to_index < len(rules) - 1 or
                any(item is not None for item in (kind, values, action, destination, no_resolve))):
            raise ValueError("Cannot move the final fallback or modify rule contents")
        next_rules = [*rules]
        item = next_rules.pop(index)
        next_rules.insert(to_index, item)
    elif operation == "native_rule_fallback":
        if (index is not None or to_index is not None or
                any(item is not None for item in (kind, values, action, no_resolve))):
            raise ValueError("Only a supported fallback destination may change")
        next_rules = deepcopy(rules)
        next_rules[-1].pop("client_chain", None)
        next_rules[-1].update(_native_rule_target("block" if destination is None else "allow",
                                                  destination, group_names))
    elif operation == "native_rule_remove":
        if not existing or to_index is not None or any(
            item is not None for item in (kind, values, action, destination, no_resolve)
        ):
            raise ValueError("Cannot remove the final fallback or an unknown native rule")
        next_rules = [*rules[:index], *rules[index + 1:]]
    else:
        raise ValueError("Unsupported native routing rule operation")
    changed = deepcopy(entries)
    changed[matches[0]]["rules"] = next_rules
    return changed
