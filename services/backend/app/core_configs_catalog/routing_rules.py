"""Safe typed matching rules for native BlazeCore listener routing.

Only an explicit final allow fallback is editable. Imported mask rules,
automatic Anti-DPI and unknown condition structures remain untouched.
The browser receives rule types and counts, never private match values.
"""

from copy import deepcopy
from ipaddress import ip_network
from typing import Any


def _simple_native_rule(rule: Any) -> bool:
    if not isinstance(rule, dict) or set(rule) - {"conditions", "action", "client_chain"}:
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
                })
        result.append({
            "name": entry["name"],
            "editable": editable,
            "rule_count": len(rules) if isinstance(rules, list) else 0,
            "rules": summary,
        })
    return result


def _match_values(kind: str, values: list[str]) -> list[str]:
    if kind not in {"ip_cidr", "domain_keyword"} or not isinstance(values, list):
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


def change_native_routing_rule(entries: list[dict], *, operation: str, name: str,
                               index: int | None = None, kind: str | None = None,
                               values: list[str] | None = None, action: str | None = None,
                               destination: str | None = None) -> list[dict]:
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
    source = entries[matches[0]]
    rules = source["rules"]
    if operation == "native_rule_add":
        if len(rules) >= 64 or index is not None:
            raise ValueError("Native rule count or insertion position is invalid")
        matched = _match_values(kind, values)
        if action == "block":
            if destination is not None:
                raise ValueError("Blocked traffic must not have a routing destination")
            rule = {"conditions": {kind: matched}, "action": "block"}
        elif action == "allow":
            if destination == "DIRECT":
                target = {"protocol": {"type": "direct"}}
            elif isinstance(destination, str) and any(
                entry.get("client_group") == destination for entry in entries if isinstance(entry, dict)
            ):
                target = destination
            else:
                raise ValueError("Allowed native route requires an existing group or DIRECT")
            rule = {"conditions": {kind: matched}, "action": "allow", "client_chain": target}
        else:
            raise ValueError("Unsupported native rule action")
        next_rules = [*rules[:-1], rule, rules[-1]]
    elif operation == "native_rule_remove":
        if (type(index) is not int or index < 0 or index >= len(rules) - 1
                or any(item is not None for item in (kind, values, action, destination))):
            raise ValueError("Cannot remove the final fallback or an unknown native rule")
        next_rules = [*rules[:index], *rules[index + 1:]]
    else:
        raise ValueError("Unsupported native routing rule operation")
    changed = deepcopy(entries)
    changed[matches[0]]["rules"] = next_rules
    return changed
