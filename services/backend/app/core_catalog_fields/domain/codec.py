"""Lossless native JSON v1 projections; encryption and storage live outside."""

import json
from copy import deepcopy

_DOCUMENT_SECTIONS = ("dns", "chains", "rule_sets", "probes")
_NAMED_SECTIONS = ("inbounds", "outbounds", "groups", "certificates", "routing")
_ALLOWED_SECTIONS = frozenset(("version", "settings", *_DOCUMENT_SECTIONS, *_NAMED_SECTIONS))
_RULE_OPTIONS = frozenset(("anti_dpi", "anti_dpi_auto", "no_resolve"))
_ROUTING_MATCH_FIELDS = frozenset(("conditions", "mask", "masks"))


def _action(rule: dict, doc: dict, key: str, hint: dict) -> dict:
    if rule.pop("action") == "block":
        return {"type": "reject"}
    field = "client_chains" if "client_chains" in rule else "client_chain"
    hint["via"] = field if field in rule else None
    target = rule.pop(field, "direct")
    if target == {"protocol": {"type": "direct"}}:
        hint["inline"] = "direct"
        target = "direct"
    elif not isinstance(target, str):
        hint["inline"] = "group"
        doc.setdefault("groups", {})[key] = {"type": "round-robin", field: target}
        target = key
    return {"type": "route", "target": target}


def _take_source_predicate(rule: dict) -> tuple[str, object]:
    if not isinstance(rule, dict) or rule.get("action") not in ("allow", "block"):
        raise ValueError("Invalid routing action")
    keys = rule.keys() & _ROUTING_MATCH_FIELDS
    if len(keys) != 1:
        raise ValueError("Expected one routing predicate")
    field = keys.pop()
    return field, rule.pop(field)


def _policy(rules: list, doc: dict, name: str, meta: dict) -> dict:
    ordered = []
    default = {"type": "reject"}
    hints = meta["rules"] = []
    for index, rule in enumerate(rules):
        field, match = _take_source_predicate(rule)
        hint = {"match": field}
        hints.append(hint)
        action = _action(rule, doc, f"wl-inline-{name}-{index}", hint)
        if rule.keys() - _RULE_OPTIONS:
            raise ValueError("Unsupported rule option")
        if index == len(rules) - 1 and match == {"any_destination": True} and not rule:
            default = action
            hint["default"] = True
        else:
            ordered.append({"match": match, "action": action, **rule})
    return {"rules": ordered, "default": default}


def source_record(entries: list[dict]) -> dict:
    """Only field spelling and stable projection order live outside the native source."""
    document = {"version": 1}
    order = []
    for item in deepcopy(entries):
        if "document_sections" in item:
            order.append(_source_document_sections(document, item["document_sections"]))
        elif "global_settings" in item:
            document["settings"] = item["global_settings"]
            order.append({"section": "settings"})
        else:
            section, name, value, meta = _source_named_entry(item, document)
            _insert_named_entry(document, section, name, value)
            order.append({"section": section, "name": name, **meta})
    return {"document": document, "order": order}


def _source_document_sections(document: dict, sections: dict) -> dict:
    for name, values in sections.items():
        dest = document.setdefault(name, {})
        if dest.keys() & values.keys():
            raise ValueError("Duplicate named object")
        dest.update(values)
    return {"section": "document_sections", "keys": {name: sorted(values) for name, values in sections.items()}}


def _source_named_entry(item: dict, document: dict) -> tuple[str, str, dict, dict]:
    if "pem" in item:
        name = item.pop("pem")
        item["type"] = "pem"
        return "certificates", name, item, {}
    if "client_group" in item:
        name = item.pop("client_group")
        section, item, hints = _source_group(item)
        return section, name, item, hints
    name = item.pop("name")
    return "inbounds", name, item, _source_inbound_routing(item, document, name)


def _insert_named_entry(document: dict, section: str, name: str, value: dict) -> None:
    dest = document.setdefault(section, {})
    if name in dest or name.startswith("wl-inline-"):
        raise ValueError("Reserved or duplicate native object name")
    dest[name] = value


def _is_bare_server_chain(chain: object) -> bool:
    return isinstance(chain, dict) and "address" in chain and "protocol" in chain and "name" not in chain


def _source_group(item: dict) -> tuple[str, dict, dict]:
    if set(item) == {"client_chain"}:
        chain = item["client_chain"]
        if _is_bare_server_chain(chain):
            chain["server"] = chain.pop("address")
            return "outbounds", chain, {}
        if chain == {"protocol": {"type": "direct"}}:
            return "outbounds", chain, {"direct": True}
    if "anti_dpi" not in item:
        return "groups", item, {}
    direct = item.pop("client_chain")
    is_short = direct == "direct"
    source = {"protocol": {"type": "direct"}} if is_short else direct
    return "outbounds", {**source, **item}, {"short": is_short}


def _source_inbound_routing(item: dict, document: dict, name: str) -> dict:
    if "address" in item:
        item["listen"] = item.pop("address")
    if "routing" in item:
        return {"linked": True}
    meta = {} if "rules" in item else {"implicit_rules": True}
    policy = _policy(item.pop("rules", []), document, name, meta)
    if name in document.get("routing", {}):
        raise ValueError("Duplicate named policy")
    document.setdefault("routing", {})[name] = policy
    item["routing"] = name
    return meta


def _rules(doc: dict, name: str, meta: dict) -> list:
    policy = doc["routing"][name]
    rules = []
    for index, hint in enumerate(meta["rules"]):
        if hint.get("default"):
            rule = {"conditions": {"any_destination": True}}
            action = policy["default"]
        else:
            rule = dict(policy["rules"][index])
            action = rule.pop("action")
            rule[hint["match"]] = rule.pop("match")
        rule["action"] = "block" if action["type"] == "reject" else "allow"
        if via := hint.get("via"):
            target = action["target"]
            if hint.get("inline") == "group":
                target = doc["groups"][target][via]
            elif hint.get("inline") == "direct":
                target = {"protocol": {"type": "direct"}}
            rule[via] = target
        rules.append(rule)
    return rules


def project_record(record: dict) -> list[dict]:
    doc = record["document"]
    if type(doc.get("version")) is not int or doc["version"] != 1:
        raise ValueError("Expected JSON v1")
    return [_project_entry(doc, meta) for meta in record["order"]]


def _project_entry(doc: dict, meta: dict) -> dict:
    section = meta["section"]
    if section == "document_sections":
        return {"document_sections": {key: {k: doc[key][k] for k in names} for key, names in meta["keys"].items()}}
    if section == "settings":
        return {"global_settings": doc["settings"]}
    name = meta["name"]
    item = dict(doc[section][name])
    if section == "inbounds":
        return _project_inbound(doc, meta, name, item)
    if section == "outbounds":
        return _project_outbound(meta, name, item)
    if section == "groups":
        item["client_group"] = name
        return item
    if section == "certificates":
        item.pop("type")
        item["pem"] = name
        return item
    raise ValueError("Unknown editor section")


def _project_inbound(doc: dict, meta: dict, name: str, item: dict) -> dict:
    item["name"] = name
    if "listen" in item:
        item["address"] = item.pop("listen")
    policy = item["routing"] if meta.get("linked") else item.pop("routing")
    if meta.get("implicit_rules"):
        return item
    if "rules" in meta:
        item["rules"] = _rules(doc, policy, meta)
    elif not meta.get("linked"):
        item["rules"] = _builtin_rules(policy)
    return item


def _project_outbound(meta: dict, name: str, item: dict) -> dict:
    if meta.get("direct"):
        return {"client_group": name, "client_chain": item}
    if "server" in item:
        item["address"] = item.pop("server")
        return {"client_group": name, "client_chain": item}
    binding = item.pop("anti_dpi")
    return {"client_group": name, "anti_dpi": binding, "client_chain": "direct" if meta["short"] else item}


def _contains_unresolved(value: object) -> bool:
    if isinstance(value, dict):
        return "$waylane_protected" in value or any(_contains_unresolved(v) for v in value.values())
    if isinstance(value, list):
        return any(_contains_unresolved(v) for v in value)
    return isinstance(value, str) and value.startswith("REPLACE_WITH_")


def _validate_import_document(doc: dict) -> None:
    if _contains_unresolved(doc):
        raise ValueError("Replace all template placeholders before import")
    if (
        type(doc.get("version")) is not int
        or doc["version"] != 1
        or doc.keys() - _ALLOWED_SECTIONS
        or any(not isinstance(value, dict) for key, value in doc.items() if key != "version")
    ):
        raise ValueError("Unsupported BlazeCore JSON v1 document")
    for section in _NAMED_SECTIONS:
        if any(not isinstance(item, dict) for item in doc.get(section, {}).values()):
            raise ValueError("Expected named objects")


def import_document(doc: dict) -> list[dict]:
    """Admit native JSON only. Reject fields that a typed edit would silently lose."""
    _validate_import_document(doc)
    entries = []
    sections = {key: doc[key] for key in _DOCUMENT_SECTIONS if key in doc}
    if sections:
        entries.append({"document_sections": sections})
    if "settings" in doc:
        entries.append({"global_settings": doc["settings"]})
    entries.extend(_import_named_egress(doc))
    used = set()
    inbounds = doc.get("inbounds", {})
    policies = doc.get("routing", {})
    for name, inbound in inbounds.items():
        entries.append(_import_inbound(name, inbound, inbounds, policies, sections, used))
    if policies.keys() - used:
        sections.setdefault("routing", {}).update({key: policies[key] for key in policies.keys() - used})
    if sections and not any("document_sections" in entry for entry in entries):
        entries.append({"document_sections": sections})
    return entries


def _import_named_egress(doc: dict):
    for name, cert in doc.get("certificates", {}).items():
        if cert.keys() != {"type", "data"} or cert["type"] != "pem":
            raise ValueError("Only inline certificates are supported")
        yield {"pem": name, "data": cert["data"]}
    for name, item in doc.get("outbounds", {}).items():
        if name == "direct" and item == {"protocol": {"type": "direct"}}:
            continue
        yield _import_outbound(name, item)
    for name, group in doc.get("groups", {}).items():
        if "client_group" in group:
            raise ValueError("Use named groups")
        yield {"client_group": name, **group}


def _import_outbound(name: str, item: dict) -> dict:
    leaf = dict(item)
    if name == "direct" or "address" in leaf or "name" in leaf:
        raise ValueError("Invalid outbound")
    if "server" in leaf:
        leaf["address"] = leaf.pop("server")
    elif leaf.get("protocol") != {"type": "direct"}:
        raise ValueError("Missing server")
    binding = leaf.pop("anti_dpi", None)
    entry = {"client_group": name, "client_chain": leaf}
    if binding is not None:
        entry["anti_dpi"] = binding
    return entry


def _builtin_rules(policy: str) -> list[dict]:
    rule = {"conditions": {"any_destination": True}, "action": "block"}
    if policy == "allow-all-direct":
        rule.update(action="allow", client_chain={"protocol": {"type": "direct"}})
    return [rule]


def _import_inbound(name: str, inbound: dict, inbounds: dict, policies: dict, sections: dict, used: set) -> dict:
    item = dict(inbound)
    if {"address", "name", "rules"} & item.keys():
        raise ValueError("Use named inbounds")
    item["name"] = name
    if "listen" in item:
        item["address"] = item.pop("listen")
    policy = item.pop("routing", None)
    if policy in ("block-all", "allow-all-direct"):
        item["rules"] = _builtin_rules(policy)
    else:
        _apply_imported_routing(item, name, policy, inbounds, policies, sections, used)
    return item


def _apply_imported_routing(
    item: dict, name: str, policy: object, inbounds: dict, policies: dict, sections: dict, used: set
) -> None:
    if not isinstance(policy, str) or policy not in policies:
        raise ValueError("Unknown routing policy")
    used.add(policy)
    definition = policies[policy]
    rules = definition.get("rules", [])
    if definition.keys() - {"rules", "default"} or not isinstance(rules, list):
        raise ValueError("Unsupported routing policy")
    if _is_linked_policy(policy, name, rules, inbounds):
        sections.setdefault("routing", {})[policy] = definition
        item["routing"] = policy
        return
    default = {"match": {"any_destination": True}, "action": definition.get("default")}
    item["rules"] = [_import_routing_rule(rule) for rule in [*rules, default]]


def _is_linked_policy(policy: str, name: str, rules: list, inbounds: dict) -> bool:
    return (
        policy != name
        or any(isinstance(rule, str) for rule in rules)
        or any(other != name and value.get("routing") == policy for other, value in inbounds.items())
    )


def _import_routing_rule(rule: dict) -> dict:
    if not isinstance(rule, dict) or "match" not in rule or "action" not in rule:
        raise ValueError("Invalid routing rule")
    options = dict(rule)
    predicate = options.pop("match")
    action = options.pop("action")
    if options.keys() - _RULE_OPTIONS:
        raise ValueError("Unsupported routing option")
    options["conditions" if isinstance(predicate, dict) else "masks"] = predicate
    if action == {"type": "reject"}:
        options["action"] = "block"
    elif _is_named_route(action):
        options.update(action="allow", client_chain=action["target"])
    else:
        raise ValueError("Unsupported route action")
    return options


def _is_named_route(action: object) -> bool:
    return (
        isinstance(action, dict)
        and action.keys() == {"type", "target"}
        and action["type"] == "route"
        and isinstance(action["target"], str)
    )


def serialize_source(entries: list[dict]) -> str:
    record = source_record(entries)
    if project_record(record) != entries:
        raise ValueError("Cannot preserve editor fields")
    return json.dumps(record, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _looks_like_record(record: object) -> bool:
    return isinstance(record, dict) and set(record) == {"document", "order"}


def _verify_record(record: dict) -> None:
    if source_record(project_record(record)) != record:
        raise ValueError("Inconsistent BlazeCore source")


def parse_source(data: str) -> dict:
    record = json.loads(data)
    if not _looks_like_record(record):
        raise ValueError("Expected a migrated BlazeCore document")
    _verify_record(record)
    return record


def is_document_record(data: str) -> bool:
    """Distinguish pilot arrays without converting them."""
    record = json.loads(data)
    if not _looks_like_record(record):
        return False
    _verify_record(record)
    return True
