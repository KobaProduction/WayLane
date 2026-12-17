"""Named chains, reusable probes and groups of named paths for BlazeCore JSON v1."""

from copy import deepcopy

from app.core_configs_catalog.domain import _native_url_test_options


def _sections(entries):
    return next((entry["document_sections"] for entry in entries if "document_sections" in entry), {})


def _refs(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from _refs(item)
    elif isinstance(value, dict):
        for key in ("client_chains", "client_chain", "chain", "pool"):
            if key in value:
                yield from _refs(value[key])


def _validate_paths_registry(entries, chains, probes, groups) -> None:
    taken = {e.get("name") or e.get("pem") for e in entries}
    if set(chains) & (groups.keys() | taken) or len(chains) > 32 or len(probes) > 32:
        raise ValueError("Duplicate or excessive named paths")
    for key in [*chains, *probes]:
        if not key or len(key) > 128 or key.startswith(("waylane-", "wl-inline-")) or key == "direct":
            raise ValueError("Invalid path name")
    for value in chains.values():
        if not isinstance(value, dict) or set(value) != {"chain"} or not value["chain"]:
            raise ValueError("Invalid chain")


def _validate_probe_references(probes, groups) -> None:
    for probe in probes.values():
        match probe:
            case dict():
                _native_url_test_options({"interval": 300, "timeout": 5000, "lazy": True, "tolerance": 50, **probe})
            case _:
                raise ValueError("Invalid probe")
    for group in groups.values():
        if "probe" in group and (group.get("type") != "url-test" or not isinstance(group["probe"], str)
                or group["probe"] not in probes or {"url", "interval", "timeout", "tolerance", "lazy"} & group.keys()):
            raise ValueError("Invalid probe reference")


def _visit_path(name, path, objects, visited) -> None:
    if name == "direct" or name in visited:
        return
    if name in path or name not in objects:
        raise ValueError("Unknown or recursive path")
    for child in _refs(objects[name]):
        _visit_path(child, path | {name}, objects, visited)
    visited.add(name)


def validate_paths(entries):
    sections = _sections(entries)
    chains, probes = sections.get("chains", {}), sections.get("probes", {})
    groups = {e["client_group"]: e for e in entries if "client_group" in e}
    _validate_paths_registry(entries, chains, probes, groups)
    _validate_probe_references(probes, groups)
    objects = {**groups, **chains}
    visited = set()
    for name in objects:
        _visit_path(name, set(), objects, visited)


def _members(group):
    values = group.get("client_chains")
    if not isinstance(values, list) or not values:
        return None
    if all(isinstance(item, dict) and set(item) == {"chain"} and isinstance(item["chain"], list)
           and len(item["chain"]) == 1 and isinstance(item["chain"][0], str) for item in values):
        return [v["chain"][0] for v in values]
    return None


def _chain_inventory(sections):
    for name, value in sections.get("chains", {}).items():
        hops = value["chain"]
        editable = isinstance(hops, list) and all(isinstance(v, str) for v in hops)
        yield {"section": "chains", "name": name, "members": hops if editable else [], "editable": editable}


def _probe_inventory(sections):
    for name, value in sections.get("probes", {}).items():
        yield {"section": "probes", "name": name, "editable": True,
               "interval": value.get("interval", 300), "timeout": value.get("timeout", 5000),
               "tolerance": value.get("tolerance", 50), "lazy": value.get("lazy", True)}


def _group_inventory(groups):
    for group in groups:
        members = _members(group)
        if members and (group.get("type") != "url-test" or group.get("probe")):
            yield {"section": "groups", "name": group["client_group"], "members": members,
                   "strategy": group.get("type", "round-robin"), "probe": group.get("probe"),
                   "default": group.get("default"), "editable": True}


def _policy_path_users(name, sections):
    for section in ("routing", "rule_sets"):
        for policy, value in sections.get(section, {}).items():
            actions = [item["action"] for item in value.get("rules", []) if isinstance(item, dict)]
            if any(action.get("target") == name for action in [*actions, value.get("default", {})]):
                yield policy


def _path_users(name, entries, sections) -> list:
    direct_users = [e.get("name") or e.get("client_group") for e in entries
                    if (e.get("name") or e.get("client_group")) and
                    (name in _refs(e) or any(name in _refs(rule) for rule in e.get("rules", [])))]
    direct_users.extend(k for k, v in sections.get("chains", {}).items() if name in _refs(v))
    direct_users.extend(_policy_path_users(name, sections))
    return direct_users


def path_inventory(entries):
    sections = _sections(entries)
    groups = [e for e in entries if "client_group" in e]
    items = [*_chain_inventory(sections), *_probe_inventory(sections), *_group_inventory(groups)]
    for item in items:
        name = item["name"]
        if item["section"] == "probes":
            item["used_by"] = [group["client_group"] for group in groups if group.get("probe") == name]
        else:
            item["used_by"] = _path_users(name, entries, sections)
    return items


def _path_group(change, members) -> dict:
    strategy = change["strategy"]
    group = {"client_group": change["name"], "type": strategy,
             "client_chains": [{"chain": [value]} for value in members]}
    if strategy == "selector":
        if change.get("default") not in members:
            raise ValueError("Choose a default member")
        group["default"] = change["default"]
    elif strategy == "url-test":
        if len(members) < 2 or not change.get("probe"):
            raise ValueError("URL-test requires two paths and a probe")
        group["probe"] = change["probe"]
    return group


def _edit_named_path(result, change, members, remove) -> None:
    name, section = change["name"], change["section"]
    holder = next((v for v in result if "document_sections" in v), None)
    if holder is None:
        holder = {"document_sections": {}}
        result.append(holder)
    sections = holder["document_sections"]
    registry = sections.setdefault(section, {})
    if remove:
        del registry[name]
        if not registry:
            del sections[section]
        if not sections:
            result.remove(holder)
    elif section == "chains":
        registry[name] = {"chain": members}
    else:
        registry[name] = _native_url_test_options(
            {key: change.get(key) for key in ("url", "interval", "timeout", "tolerance", "lazy")}, registry.get(name))


def _apply_path_edit(result, change, members, old, remove) -> None:
    if change["section"] == "groups":
        if old:
            result.remove(next(e for e in result if e.get("client_group") == change["name"]))
        if not remove:
            result.append(_path_group(change, members))
    else:
        _edit_named_path(result, change, members, remove)


def edit_path(entries, change):
    result = deepcopy(entries)
    name, section = change["name"], change["section"]
    old = next((v for v in path_inventory(entries) if v["section"] == section and v["name"] == name), None)
    if old and not old["editable"] or change["create"] != (old is None):
        raise ValueError("Path changed or protected")
    remove = change["operation"] == "path_remove"
    if remove and (not old or old["used_by"]):
        raise ValueError("Path is in use")
    members = change.get("members") or []
    if not remove and section != "probes" and (not members or len(members) != len(set(members))):
        raise ValueError("Choose distinct paths")
    _apply_path_edit(result, change, members, old, remove)
    return result
