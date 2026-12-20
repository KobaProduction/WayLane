"""Durable per-node cutover. The WSS publisher advances one committed step at a time."""

from time import time
from uuid import uuid4

from sqlalchemy import delete, insert, select, update
from sqlalchemy.exc import IntegrityError

from app.blazecore_apply.domain import ApplyConflict
from app.blazecore_control.domain import StateConflict
from app.blazecore_native_gate.domain import Conflict as ProfileConflict
from app.blazecore_replacement.adapters.guard import replacement_switching
from app.core_configs_catalog.adapters.apply_plan import reject_queued
from app.core_configs_catalog.adapters.repository import supports_document_assignment
from app.core_runtime.application import advance_switch, recover_switch
from app.core_runtime.domain.switch import SwitchFailed, SwitchStep
from app.db.base import begin_immediate_if_sqlite
from app.db.core_occupancy import SWITCH_RESULTS, core_slot_available, switch_owner
from app.db.models import node_core_commands as commands
from app.nats.node_presence import core_progress

from . import node_commands as runtime, switch_config, switch_state

FAILURES = (runtime.Conflict, SwitchFailed, ApplyConflict, ProfileConflict, StateConflict, ValueError, IntegrityError)


async def _baseline(db, node, source, target, expected):
    engine = source["engine"]
    if await replacement_switching(db, node):
        raise runtime.Conflict("replacement_pending")
    row = await runtime._row(db, runtime.TABLES[engine], node)
    if not runtime._confirmed(row, source["status"]) or row["generation"] != source["generation"]:
        raise runtime.Conflict("stale_generation")
    if row.get("release_install_operation_id") or not await core_slot_available(
        db, node, starting_xray=engine == "xray"
    ):
        raise runtime.Conflict("occupied")
    other = await runtime._row(db, runtime.TABLES[target], node)
    if (other["generation"] if other else 0) != expected:
        raise runtime.Conflict("stale_generation")
    return await _rollback_snapshot(db, node, row, engine, target)


async def _rollback_snapshot(db, node, row, engine, target):
    if engine == "blazecore":
        await reject_queued(db, node, row["generation"])
        if row["last_error"] != "switch_detached":
            await runtime._profile_guard(db, node, engine, "restart", row["generation"])
    previous = await switch_state.snapshot(db, node, engine, row)
    if engine == "xray" and (engine == target or row["runtime_status"] == "disabled"):
        switch_state.pinned_artifact(engine, previous)
    return previous


async def _check_config_support(db, node, engine):
    registration = await runtime._row(db, runtime.registrations, node)
    caps = registration["capabilities"]
    if runtime.PREPARE_CONFIG not in caps or (engine == "blazecore" and not supports_document_assignment(caps)):
        raise runtime.Conflict("prepare_unsupported")


def _target_artifact(engine, source, config, previous, artifact):
    if artifact:
        return artifact
    if source["engine"] != engine or source["status"] != "disabled":
        raise runtime.Conflict("invalid_configuration")
    if not config and (not previous["detached"] or source.get("config_id")):
        raise runtime.Conflict("invalid_configuration")
    return switch_state.pinned_artifact(engine, previous)


async def start(db, node, engine, expected, artifact, source, config, request_id=None):
    await runtime._lock(db, node, engine, "prepare")
    previous = await _baseline(db, node, source, engine, expected)
    switch_state.validate_origin(source, previous)
    artifact = _target_artifact(engine, source, config, previous, artifact)
    if config:
        await _check_config_support(db, node, engine)
    request = {
        "request_id": request_id,
        "source": source,
        "same": source["engine"] == engine,
        "expected": expected,
        "version": artifact["version"],
        "artifact": artifact,
        "config": config,
        "previous": previous,
    }
    await switch_config.preflight(db, node, engine, request)
    return await _queue_switch(db, node, engine, request)


async def _queue_switch(db, node, engine, request):
    expected = request["expected"]
    queued = await runtime.queue_locked(db, node, engine, "prepare", expected + 1, request["artifact"])
    request["prepare"] = queued["operation_id"]
    row = {
        "node_uuid": node,
        "operation": "switch",
        "operation_id": str(uuid4()),
        "generation": expected + 1,
        "engine": engine,
        "status": "staging",
        "request": request,
        "events": [],
        "expires_at": queued["expires_at"],
    }
    await db.execute(delete(commands).where(runtime._key(node, "switch")))
    await db.execute(insert(commands).values(**row))
    await db.commit()
    await core_progress(node, engine, expected + 1, "changed")
    return public(row)


def public(row):
    return {**runtime._view(row), "version": row["request"]["version"], "request_id": row["request"].get("request_id")}


async def current(db, node, *, lock=False):
    query = select(commands).where(runtime._key(node, "switch"))
    result = await db.execute(query.with_for_update() if lock else query)
    return result.mappings().one_or_none()


class Switch:
    def __init__(self, db, row):
        self.db = db
        self.node = row["node_uuid"]
        self.engine = row["engine"]
        self.key = row["operation_id"]
        self.request = dict(row["request"])
        self.source = self.request["source"]
        self.phase = row["status"]
        self.expires_at = row["expires_at"]
        self.step = SwitchStep(
            self.phase, self.expires_at <= time(), self.source["engine"], self.engine,
            self.request["same"], self.source["status"] == "disabled", bool(self.request["config"]),
            self.request["previous"].get("detached", False),
        )
        self.changed = False

    async def save(self, phase):
        data = self.request
        if phase in SWITCH_RESULTS and phase != "recovery_failed":
            data = {"version": data["version"], "request_id": data["request_id"]}
        await self.db.execute(
            update(commands)
            .where(commands.c.operation_id == self.key)
            .values(status=phase, request=data, expires_at=int(time()) + 330)
        )
        self.changed = True

    async def desired(self, engine, generation):
        row = await runtime._row(self.db, runtime.TABLES[engine], self.node)
        if not row or row["generation"] != generation:
            raise runtime.Conflict("stale_generation")
        return row

    async def prepared(self):
        req = self.request
        receipt = await runtime.lookup(self.db, self.node, "prepare", req["prepare"])
        if receipt and receipt["status"] in ("sent", "pending"):
            return False
        if not receipt or receipt["status"] != "ok":
            raise runtime.Conflict("prepare_failed")
        previous = await _baseline(self.db, self.node, self.source, self.engine, req["expected"])
        if previous != req["previous"]:
            raise runtime.Conflict("stale_generation")
        if req["config"]:
            await _check_config_support(self.db, self.node, self.engine)
        await switch_config.preflight(self.db, self.node, self.engine, req)
        if time() >= min(self.expires_at, receipt["expires_at"]):
            raise runtime.Conflict("prepare_failed")
        return True

    async def stop(self):
        await switch_state.stop(self.db, self.node, self.step.source, self.source["generation"] + 1)
        await self.save("stopping")

    async def stop_status(self, removing):
        engine = self.engine if removing else self.step.source
        generation = self.request["target"] if removing else self.source["generation"] + 1
        row = await self.desired(engine, generation)
        if runtime._confirmed(row, "stopped"):
            return "stopped"
        return "error" if row["runtime_status"] == "error" else "pending"

    async def install(self):
        req = self.request
        if self.step.detached:
            await switch_state.reuse_stop(self.db, self.node, self.step.source)
        expected = req["expected"] + int(req["same"] and not self.step.detached)
        await switch_state.install(self.db, self.node, self.engine, expected, req["artifact"], req["config"])
        req["target"] = expected + 1
        await self.save("installing")

    async def profile(self, generation):
        profile = await switch_config.profile_for(self.db, self.node)
        if profile and (profile["status"] == "error" or profile["generation"] != generation):
            raise runtime.Conflict("profile_failed")
        return profile

    async def observed(self, engine, generation):
        row = await self.desired(engine, generation)
        if runtime._confirmed(row, "disabled"):
            return "disabled"
        if not runtime._confirmed(row, "running"):
            return "error" if row["runtime_status"] == "error" else "pending"
        if engine == "blazecore":
            profile = await self.profile(generation)
            if profile and (profile["status"] != "applied" or profile["applied_revision"] != profile["revision"]):
                return "pending"
        return "running"

    async def target_status(self):
        return await self.observed(self.engine, self.request["target"])

    async def recovery_status(self):
        return await self.observed(self.step.source, self.request["recovery"])

    async def selected(self):
        config = self.request["config"]
        if not config or self.engine != "blazecore":
            return False
        profile = await self.profile(self.request["target"])
        return bool(
            profile
            and profile["source_config_id"] == config["id"]
            and profile["source_config_revision"] == config["revision"]
        )

    async def apply_xray(self):
        generation = self.request["target"]
        if switch_config.preserved_tags(self.request) is not None:
            await switch_state.restore_document(self.db, self.node, self.request["previous"])
        self.request["target"] += 1
        await self.save("configuring")
        await switch_config.apply_xray(self.db, self.node, self.request, generation)

    async def prepare_blaze(self):
        generation = self.request["target"]
        profile = await self.profile(generation)
        await switch_config.prepare_blaze(self.db, self.node, generation, self.request, profile, self.save)

    async def confirm_blaze(self):
        await switch_config.confirm_blaze(self.db, self.node, self.request["target"], self.request, self.save)

    async def verify_assignment(self):
        config = self.request["config"]
        if not config:
            return
        row = await self.desired(self.engine, self.request["target"])
        table = runtime.sources if self.engine == "xray" else runtime.profiles
        data = await runtime._row(self.db, table, self.node)
        selected = switch_state.selection(self.engine, row, data or {})
        if selected != (str(config["id"]), config["revision"]):
            raise runtime.Conflict("configuration_changed")
        if self.engine == "xray":
            await switch_config.verify_tags(self.db, self.node, self.request, row["config"])

    async def retire(self, engine):
        await switch_state.retire(self.db, self.node, engine)

    async def remove_failed(self):
        req = self.request
        await self.desired(self.engine, req["target"])
        req["target"] += 1
        await switch_state.remove_failed(self.db, self.node, self.engine, req["target"])
        await self.save("removing")

    async def restore(self, mode):
        req = self.request
        base = self.source["generation"] + int(not self.step.detached)
        if self.phase == "removing" and req["same"]:
            base = req["target"]
        row = await self.desired(self.step.source, base)
        if not runtime._confirmed(row, "stopped"):
            raise runtime.Conflict("stop_required")
        req["recovery"] = base + 1
        phase = await switch_state.restore(self.db, self.node, req, base + 1, mode)
        await self.save(phase)

    async def restore_config(self):
        old = self.request["previous"]
        await switch_state.restore_document(self.db, self.node, old)
        self.request["recovery"] += 1
        values = {**old["desired"], **switch_state._pending(self.request["recovery"], "deploy")}
        await switch_state.write(self.db, runtime.xray, self.node, values)
        await self.save("restoring")

    async def fail(self):
        if self.step.expired:
            if self.phase == "stopping":
                await switch_state.expire(self.db, self.node, self.step.source, self.source["generation"] + 1)
            elif self.phase == "removing":
                await switch_state.expire(self.db, self.node, self.engine, self.request["target"])
            elif "recovery" in self.request:
                await switch_state.expire(self.db, self.node, self.step.source, self.request["recovery"])
        await self.save("recovery_failed")


async def add_candidate(db, node, command, payload):
    if command["operation"] != "prepare":
        return True
    row = await current(db, node)
    if not row or row["status"] != "staging" or row["request"]["prepare"] != command["operation_id"]:
        return True
    if not row["request"]["config"]:
        return True
    try:
        payload.update(await switch_config.wire_candidate(db, node, row["engine"], row["request"]))
        return True
    except FAILURES:
        return False


async def _locked(db, node, operation):
    await begin_immediate_if_sqlite(db)
    registration = await runtime._row(db, runtime.registrations, node)
    row = await current(db, node, lock=True)
    if (
        not registration
        or registration["status"] != "approved"
        or not row
        or row["operation_id"] != operation
        or row["status"] in SWITCH_RESULTS
    ):
        return None
    return Switch(db, row)


async def _recover(db, job):
    await db.rollback()
    retry = await _locked(db, job.node, job.key)
    if not retry or retry.phase != job.phase:
        return None
    try:
        with switch_owner(db, job.key):
            await recover_switch(retry)
    except FAILURES:
        await db.rollback()
        retry = await _locked(db, job.node, job.key)
        if not retry or retry.phase != job.phase:
            return None
        await retry.fail()
    return retry


async def _execute(db, node, operation):
    job = await _locked(db, node, operation)
    if not job:
        return False
    try:
        with switch_owner(db, job.key):
            await advance_switch(job)
    except FAILURES:
        job = await _recover(db, job)
    await db.commit()
    return bool(job and job.changed)


async def advance(db, node) -> bool:
    row = await current(db, node)
    if not row or row["status"] in SWITCH_RESULTS:
        return False
    try:
        changed = await _execute(db, node, row["operation_id"])
    finally:
        await db.rollback()
    if changed:
        await core_progress(node, row["engine"], row["generation"], "changed")
    return True
