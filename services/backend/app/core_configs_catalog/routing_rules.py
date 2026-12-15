"""Safe typed matching rules for native BlazeCore listener routing.

Only an explicit final allow fallback is editable. Imported mask rules,
automatic Anti-DPI and unknown condition structures remain untouched.
The browser receives rule types and counts, never private match values.
"""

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
    if key not in {"ip_cidr", "domain_keyword"}:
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
            and rules[-1]["action"] == "allow")


def public_native_rule_summaries(entries: list[dict]) -> list[dict]:
    group_names = {
        item["client_group"] for item in entries
        if isinstance(item, dict) and isinstance(item.get("client_group"), str)
    }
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
                    "destination": chain if isinstance(chain, str) else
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
    return result


def _match_values(kind: str, values: list[str]) -> list[str]:
    if (kind not in {"ip_cidr", "domain_keyword"} or not isinstance(values, list)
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


def _native_rule_replacement(
    kind: str | None, values: list[str] | None, action: str | None,
    destination: str | None, groups: set[str], no_resolve: bool | None,
) -> dict:
    validated = _match_values(kind, values)
    rule = {"conditions": {kind: validated},
            **_native_rule_target(action, destination, groups)}
    if no_resolve is not None:
        if type(no_resolve) is not bool:
            raise ValueError("Native no_resolve must be a boolean")
        rule["no_resolve"] = no_resolve
    return rule


def change_native_routing_rule(
    entries: list[dict], *, operation: str, name: str,
    index: int | None = None, to_index: int | None = None,
    kind: str | None = None, values: list[str] | None = None,
    action: str | None = None, destination: str | None = None,
    no_resolve: bool | None = None,
) -> list[dict]:
    """Make one typed rule change while retaining all unrelated encrypted native fields.

    The browser never supplies the original match values. Re-targeting keeps
    them sealed, replacement requires a complete new condition list, and
    reordering preserves entire native objects. The final fallback is immutable.
    """
    matches = [
        i for i, entry in enumerate(entries)
        if isinstance(entry, dict) and entry.get("name") == name
        and isinstance(entry.get("protocol"), dict)
    ]
    group_names = {
        item["client_group"] for item in entries
        if isinstance(item, dict) and isinstance(item.get("client_group"), str)
    }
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
        next_rules[-1]["client_chain"] = _native_rule_target(
            "allow", destination, group_names,
        )["client_chain"]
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