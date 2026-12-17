"""Named routing objects. Never include private match values in the inventory."""

from copy import deepcopy

from app.core_configs_catalog.routing_rules import editable_shared_rule_owner


def _sections(entries):
    return next((e["document_sections"] for e in entries if "document_sections" in e), {})


def _references(definition):
    return {r for r in definition.get("rules", []) if isinstance(r, str)}


def validate_policies(entries):
    sections = _sections(entries)
    policies, sets = sections.get("routing", {}), sections.get("rule_sets", {})
    targets = {"direct", *sections.get("chains", {}), *(e["client_group"] for e in entries if "client_group" in e)}
    native = {"allow-all-direct", "block-all"}
    if (policies.keys() & sets.keys() or (policies.keys() | sets.keys()) & native
            or len(policies) + len(sets) > 64):
        raise ValueError("Duplicate or reserved routing policy")
    objects = {**policies, **sets}
    for entry in entries:
        if "routing" in entry and ("rules" in entry or entry["routing"] not in policies.keys() | native):
            raise ValueError("Missing or ambiguous listener policy")
    for name, value in objects.items():
        if not name or name.startswith("waylane-") or len(name) > 128 or not isinstance(value, dict):
            raise ValueError("Invalid policy name")
        if name in sets and (value.get("type") != "rules" or set(value) != {"type", "rules"}):
            raise ValueError("Only inline rule sets are supported")
        if name in policies and (set(value) - {"rules", "default"} or "default" not in value):
            raise ValueError("Missing default action")
        rules = value.get("rules", [])
        if not isinstance(rules, list) or len(rules) > 64:
            raise ValueError("Invalid policy rules")
        for rule in rules:
            if isinstance(rule, str):
                continue
            if (not isinstance(rule, dict) or set(rule) - {"action", "match", "anti_dpi", "anti_dpi_auto", "no_resolve"}
                    or "match" not in rule or "action" not in rule):
                raise ValueError("Invalid policy rule")
            if "anti_dpi" in rule or "anti_dpi_auto" in rule:
                from app.core_configs_catalog.anti_dpi import is_managed_automatic_rule

                if rule["action"] != {"type": "route", "target": "direct"}:
                    raise ValueError("Anti-DPI requires DIRECT")
                if "anti_dpi" in rule and not isinstance(rule["anti_dpi"], str):
                    raise ValueError("Invalid profile name")
                if "anti_dpi_auto" in rule and (len(rule) != 3 or not is_managed_automatic_rule({
                    "conditions": rule["match"], "client_chain": "direct", "action": "allow",
                    "anti_dpi_auto": rule["anti_dpi_auto"],
                })):
                    raise ValueError("Invalid automatic binding")
        for action in [r["action"] for r in rules if isinstance(r, dict)] + ([value["default"]] if name in policies else []):
            if action != {"type": "reject"} and not (
                isinstance(action, dict) and set(action) == {"type", "target"} and action["type"] == "route"
                and isinstance(action["target"], str) and action["target"] in targets
            ):
                raise ValueError("Unknown policy target")
    visited = set()

    def visit(name, path):
        if name in native or name in visited:
            return
        if name in path or name not in objects:
            raise ValueError("Missing or circular rule reference")
        for child in _references(objects[name]):
            visit(child, path | {name})
        visited.add(name)

    for name in objects:
        visit(name, set())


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


def edit_policy(entries: list[dict], change: dict) -> list[dict]:
    result = deepcopy(entries)
    name = change["name"]
    op, section = change["operation"], change["section"]
    if op == "policy_unlink":
        entry = next((e for e in result if e.get("name") == name), None)
        if not entry or not entry.get("routing"):
            raise ValueError("Listener has no shared policy")
        if name in _sections(result).get("routing", {}):
            raise ValueError("Rename the listener before detaching its same-name policy")
        del entry["routing"]
        entry["rules"] = [{"conditions": {"any_destination": True}, "action": "block"}]
        return result
    if op == "policy_link":
        entry = next((e for e in result if e.get("name") == change.get("listener")), None)
        if entry is None or ("rules" in entry and (len(entry["rules"]) != 1
                or entry["rules"][0].get("conditions") != {"any_destination": True}
                or set(entry["rules"][0]) - {"action", "conditions", "client_chain"})):
            raise ValueError("Cannot replace custom listener rules")
        entry.pop("rules", None)
        entry["routing"] = name
        return result
    holder = next((e for e in result if "document_sections" in e), None)
    if holder is None:
        holder = {"document_sections": {}}
        result.append(holder)
    groups = holder["document_sections"].setdefault(section, {})
    if op == "policy_create_set":
        if section != "rule_sets" or name in groups:
            raise ValueError("Invalid rule set")
        groups[name] = {"type": "rules", "rules": []}
        return result
    if op == "policy_remove":
        if name not in groups or any(x["used_by"] for x in inventory(result) if x["name"] == name):
            raise ValueError("Policy is in use")
        if section == "rule_sets" and not editable_shared_rule_owner(section, groups[name]):
            raise ValueError("Protected shared rule body")
        del groups[name]
        if not groups:
            del holder["document_sections"][section]
        if not holder["document_sections"]:
            result.remove(holder)
        return result
    if op == "policy_copy":
        listener = next((e for e in result if e.get("name") == change.get("listener")), None)
        if not listener or not listener.get("rules") or name in groups:
            raise ValueError("Choose a listener with local rules")
        from app.core_configs_catalog.document import source_record

        doc = source_record([listener])["document"]
        if doc.get("groups"):
            raise ValueError("Inline chains require a named outbound")
        policy = doc["routing"][listener["name"]]
        groups[name] = policy if section == "routing" else {"type": "rules", "rules": policy["rules"]}
        return result
    if section != "routing":
        raise ValueError("Select a policy")
    obj = groups.setdefault(name, {"rules": []})
    target = change.get("target")
    obj["default"] = {"type": "route", "target": target} if target else {"type": "reject"}
    if change.get("references") is not None:
        if any(not isinstance(rule, str) for rule in obj.get("rules", [])):
            raise ValueError("Cannot replace inline rules")
        obj["rules"] = change["references"]
    return result
