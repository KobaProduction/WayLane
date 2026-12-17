"""Encrypted JSON v1 source and reversible projections for typed editor commands."""

import json
from copy import deepcopy

from app.operation.tls_presets import decrypt_private_key, encrypt_private_key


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


def _policy(rules: list, doc: dict, name: str, meta: dict) -> dict:
    ordered = []
    default = {"type": "reject"}
    hints = meta["rules"] = []
    for index, rule in enumerate(rules):
        if not isinstance(rule, dict) or rule.get("action") not in ("allow", "block"):
            raise ValueError("Invalid routing action")
        keys = set(rule).intersection({"conditions", "mask", "masks"})
        if len(keys) != 1:
            raise ValueError("Expected one routing predicate")
        field = keys.pop()
        match = rule.pop(field)
        hint = {"match": field}
        hints.append(hint)
        action = _action(rule, doc, f"wl-inline-{name}-{index}", hint)
        if set(rule) - {"anti_dpi", "anti_dpi_auto", "no_resolve"}:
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
        meta = {}
        if "document_sections" in item:
            for section_name, values in item["document_sections"].items():
                section_data = document.setdefault(section_name, {})
                if section_data.keys() & values.keys():
                    raise ValueError("Duplicate named object")
                section_data.update(values)
            order.append({"section": "document_sections",
                          "keys": {k: sorted(v) for k, v in item["document_sections"].items()}})
            continue
        if "global_settings" in item:
            document["settings"] = item["global_settings"]
            order.append({"section": "settings"})
            continue
        if "pem" in item:
            section, name = "certificates", item.pop("pem")
            item["type"] = "pem"
        elif "client_group" in item:
            section, name = "groups", item.pop("client_group")
            if set(item) == {"client_chain"} and isinstance(item["client_chain"], dict) and "address" in item["client_chain"] and "protocol" in item["client_chain"] and "name" not in item["client_chain"]:
                section = "outbounds"
                item = item["client_chain"]
                item["server"] = item.pop("address")
            elif set(item) == {"client_chain"} and item["client_chain"] == {"protocol": {"type": "direct"}}:
                section = "outbounds"
                item = item["client_chain"]
                meta["direct"] = True
            elif "anti_dpi" in item:
                section = "outbounds"
                direct = item.pop("client_chain")
                meta["short"] = direct == "direct"
                item = {**({"protocol": {"type": "direct"}} if meta["short"] else direct), **item}
        else:
            section, name = "inbounds", item.pop("name")
            if "address" in item:
                item["listen"] = item.pop("address")
            if "routing" in item:
                meta["linked"] = True
            elif "rules" in item:
                policy = _policy(item.pop("rules"), document, name, meta)
                if name in document.get("routing", {}):
                    raise ValueError("Duplicate named policy")
                document.setdefault("routing", {})[name] = policy
                item["routing"] = name
            else:
                item["routing"] = "allow-all-direct"
        dest = document.setdefault(section, {})
        if name in dest or name.startswith("wl-inline-"):
            raise ValueError("Reserved or duplicate native object name")
        dest[name] = item
        order.append({"section": section, "name": name, **meta})
    return {"document": document, "order": order}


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
    entries = []
    for meta in record["order"]:
        section = meta["section"]
        if section == "document_sections":
            entries.append({"document_sections": {key: {k: doc[key][k] for k in names} for key, names in meta["keys"].items()}})
            continue
        if section == "settings":
            entries.append({"global_settings": doc["settings"]})
            continue
        name = meta["name"]
        item = dict(doc[section][name])
        if section == "inbounds":
            item["name"] = name
            if "listen" in item:
                item["address"] = item.pop("listen")
            policy = item["routing"] if meta.get("linked") else item.pop("routing")
            if "rules" in meta:
                item["rules"] = _rules(doc, policy, meta)
        elif section == "outbounds" and meta.get("direct"):
            item = {"client_group": name, "client_chain": item}
        elif section == "outbounds" and "server" in item:
            item["address"] = item.pop("server")
            item = {"client_group": name, "client_chain": item}
        elif section == "outbounds":
            binding = item.pop("anti_dpi")
            item = {"client_group": name, "anti_dpi": binding,
                    "client_chain": "direct" if meta["short"] else item}
        elif section == "groups":
            item["client_group"] = name
        elif section == "certificates":
            item.pop("type")
            item["pem"] = name
        else:
            raise ValueError("Unknown editor section")
        entries.append(item)
    return entries


def encode_source(entries: list[dict]) -> str:
    record = source_record(entries)
    if project_record(record) != entries:
        raise ValueError("Cannot preserve editor fields")
    return encrypt_private_key(json.dumps(record, ensure_ascii=False, sort_keys=True,
                                          separators=(",", ":"), allow_nan=False))


def read_source(ciphertext: str | None) -> dict:
    if ciphertext is None:
        return source_record([])
    record = json.loads(decrypt_private_key(ciphertext))
    if not isinstance(record, dict) or set(record) != {"document", "order"}:
        raise ValueError("Expected a migrated BlazeCore document")
    if source_record(project_record(record)) != record:
        raise ValueError("Inconsistent BlazeCore source")
    return record

def is_document_source(ciphertext: str | None) -> bool:
    """Identify canonical JSON v1 without projecting a legacy record."""
    if ciphertext is None:
        return False
    source = json.loads(decrypt_private_key(ciphertext))
    if not isinstance(source, dict) or set(source) != {"document", "order"}:
        return False
    read_source(ciphertext)
    return True


def import_document(doc: dict) -> list[dict]:
    """Admit native JSON only. Reject fields that a typed edit would silently lose."""
    def unresolved(value):
        if isinstance(value, dict):
            return "$waylane_protected" in value or any(unresolved(v) for v in value.values())
        if isinstance(value, list):
            return any(unresolved(v) for v in value)
        return isinstance(value, str) and value.startswith("REPLACE_WITH_")

    if unresolved(doc):
        raise ValueError("Replace all template placeholders before import")
    allowed = {"version", "inbounds", "outbounds", "groups", "certificates", "routing", "settings", "dns", "chains", "rule_sets", "probes"}
    if (type(doc.get("version")) is not int or doc["version"] != 1 or set(doc) - allowed
            or any(not isinstance(value, dict) for key, value in doc.items() if key != "version")):
        raise ValueError("Unsupported BlazeCore JSON v1 document")
    entries = []
    sections = {key: doc[key] for key in ("dns", "chains", "rule_sets", "probes") if key in doc}
    if sections:
        entries.append({"document_sections": sections})
    if "settings" in doc:
        entries.append({"global_settings": doc["settings"]})
    for section in ("inbounds", "outbounds", "groups", "certificates", "routing"):
        if any(not isinstance(item, dict) for item in doc.get(section, {}).values()):
            raise ValueError("Expected named objects")
    for name, cert in doc.get("certificates", {}).items():
        if set(cert) != {"type", "data"} or cert["type"] != "pem":
            raise ValueError("Only inline certificates are supported")
        entries.append({"pem": name, "data": cert["data"]})
    for name, item in doc.get("outbounds", {}).items():
        leaf = dict(item)
        if name == "direct" and leaf == {"protocol": {"type": "direct"}}:
            continue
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
        entries.append(entry)
    for name, group in doc.get("groups", {}).items():
        if "client_group" in group:
            raise ValueError("Use named groups")
        entries.append({"client_group": name, **group})
    policies = doc.get("routing", {})
    used = set()
    for name, inbound in doc.get("inbounds", {}).items():
        item = dict(inbound)
        if {"address", "name", "rules"} & item.keys():
            raise ValueError("Use named inbounds")
        item["name"] = name
        if "listen" in item:
            item["address"] = item.pop("listen")
        policy = item.pop("routing", None)
        if policy == "block-all":
            item["rules"] = [{"conditions": {"any_destination": True}, "action": "block"}]
        elif policy != "allow-all-direct":
            if not isinstance(policy, str) or policy not in policies:
                raise ValueError("Unknown routing policy")
            used.add(policy)
            definition = policies[policy]
            if set(definition) - {"rules", "default"} or not isinstance(definition.get("rules", []), list):
                raise ValueError("Unsupported routing policy")
            if policy != name or any(isinstance(v, str) for v in definition.get("rules", [])) or any(
                other != name and value.get("routing") == policy for other, value in doc.get("inbounds", {}).items()
            ):
                sections.setdefault("routing", {})[policy] = definition
                item["routing"] = policy
                entries.append(item)
                continue
            rules = []
            for rule in [*definition.get("rules", []),
                         {"match": {"any_destination": True}, "action": definition.get("default")}]:
                if not isinstance(rule, dict) or "match" not in rule or "action" not in rule:
                    raise ValueError("Invalid routing rule")
                options = dict(rule)
                predicate = options.pop("match")
                action = options.pop("action")
                if set(options) - {"no_resolve", "anti_dpi", "anti_dpi_auto"}:
                    raise ValueError("Unsupported routing option")
                options["conditions" if isinstance(predicate, dict) else "masks"] = predicate
                if action == {"type": "reject"}:
                    options["action"] = "block"
                elif (isinstance(action, dict) and set(action) == {"type", "target"}
                      and action["type"] == "route" and isinstance(action["target"], str)):
                    options.update(action="allow", client_chain=action["target"])
                else:
                    raise ValueError("Unsupported route action")
                rules.append(options)
            item["rules"] = rules
        entries.append(item)
    if policies.keys() - used:
        sections.setdefault("routing", {}).update({key: policies[key] for key in policies.keys() - used})
    if sections and not any("document_sections" in entry for entry in entries):
        entries.append({"document_sections": sections})
    return entries
