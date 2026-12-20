"""Compile the selected revision before cutover. Reuse the normal checked assignment path after startup."""

import json
from hashlib import sha256
from uuid import uuid4

from sqlalchemy import select

from app.blazecore_apply.adapters import BackendProfiles
from app.blazecore_apply.domain import ApplyConflict, RevisionKey
from app.core_configs_catalog.adapters import apply_plan
from app.core_configs_catalog.adapters.editor import confirm_saved_assignment
from app.core_configs_catalog.adapters.xray_protection import wire_document
from app.db.models import node_agent_blazecore_profiles as profiles
from app.xray_admission_projection.adapters import managed_inbound_tags
from app.xray_admission_projection.domain import validate_managed_inbound_baseline
from app.xray_control.adapters import SQLControlState, SQLProfileGuard
from app.xray_control.domain import Deploy, deploy_queue
from app.xray_resources.adapters import editor_core_json, node_facing_editor_core_json

from .node_commands import Conflict


def _validate(version, config):
    if (
        len(json.dumps(config)) > 512000
        or not isinstance(config.get("inbounds"), list)
        or not isinstance(config.get("outbounds"), list)
    ):
        raise Conflict("invalid_configuration")
    return version


async def _xray(db, node, selection, version):
    guard = SQLProfileGuard(db, _validate, read_saved=editor_core_json, hydrate_saved=node_facing_editor_core_json)
    key = selection["id"] if selection["revision"] else int(selection["id"])
    return await guard.saved(Deploy(node, key, 0, version, selection["revision"]))


async def _blaze(db, node, selection):
    reader = BackendProfiles(db)
    saved = await reader.source(selection["id"])
    if not saved or saved["revision"] != selection["revision"] or not reader.is_modern(saved):
        raise Conflict("configuration_changed")
    profile = await profile_for(db, node)
    if reader.protected_legacy(profile):
        raise Conflict("legacy_profile")
    if profile and (profile["source_config_id"], profile["source_config_revision"]) != (
        selection["id"],
        selection["revision"],
    ):
        if profile["ports"]:
            raise Conflict("legacy_profile")
        profile = None
    entries = await reader.entries(saved)
    return await reader.candidate(profile, entries, profile["revision"] if profile else 0)


def fingerprint(config):
    return sha256(json.dumps(config, sort_keys=True, allow_nan=False).encode()).hexdigest()


async def preflight(db, node, engine, request):
    selection = request["config"]
    if not selection:
        return
    if engine == "xray":
        config = (await _xray(db, node, selection, request["version"])).public_config
        if selection["revision"]:
            config = await wire_document(db, node, config)
    else:
        config = await _blaze(db, node, selection)
    digest = fingerprint({**config, "revision": 0} if engine == "blazecore" else config)
    if digest != request.setdefault("fingerprint", digest):
        raise Conflict("configuration_changed")
    return config


async def wire_candidate(db, node, engine, request):
    config = await preflight(db, node, engine, request)
    if engine == "blazecore":
        return {"profile": config}
    selection = request["config"]
    if not selection["revision"]:
        config = await node_facing_editor_core_json(db, int(selection["id"]), config)
    return {"config": config}


def preserved_tags(request):
    config = request["config"]
    if not request["same"] or not config or config["revision"]:
        return None
    if int(config["id"]) == request["previous"]["desired"]["source_core_id"]:
        return request["previous"]["tags"]
    return None


async def verify_tags(db, node, request, config):
    tags = preserved_tags(request)
    if tags is None:
        return
    validate_managed_inbound_baseline(config, tags)
    if await managed_inbound_tags(db, node) != tags:
        raise Conflict("configuration_changed")


async def apply_xray(db, node, request, generation):
    profile = await _xray(db, node, request["config"], request["version"])
    config = profile.public_config
    if request["config"]["revision"]:
        config = await wire_document(db, node, config)
    if fingerprint(config) != request["fingerprint"]:
        raise Conflict("configuration_changed")
    await verify_tags(db, node, request, profile.public_config)
    state = SQLControlState(db)
    previous = await state.current(node, row_lock=True)
    queued = deploy_queue(profile, previous, request["version"])
    if not await state.write_and_commit(node, queued, expected_generation=generation):
        raise Conflict("stale_generation")


async def profile_for(db, node):
    query = select(profiles).where(profiles.c.node_uuid == node).with_for_update()
    return (await db.execute(query)).mappings().one_or_none()


def plan_key(node, generation, request):
    config = request["config"]
    return RevisionKey(node, config["id"], generation, request["revision"], config["revision"])


async def prepare_blaze(db, node, generation, request, profile, save):
    await preflight(db, node, "blazecore", request)
    request.update(plan=str(uuid4()), revision=profile["revision"] if profile else 0)
    await save("checking")
    await apply_plan.prepare(db, plan_key(node, generation, request), operation=request["plan"])


async def confirm_blaze(db, node, generation, request, save):
    key = plan_key(node, generation, request)
    receipt = await apply_plan.lookup(db, key.config_id, request["plan"])
    if receipt["status"] == "checking":
        return
    if receipt["status"] != "ready":
        raise ApplyConflict("Configuration check failed")
    await save("configuring")
    await confirm_saved_assignment(db, key, request["plan"], confirm_disruption=True)
