"""Bounded command mailbox shared by the API worker and the owning WSS worker."""

import re
from datetime import UTC, datetime, timedelta
from time import time
from uuid import uuid4

from sqlalchemy import delete, insert, select, update

from app.blazecore_control.domain.official import OFFICIAL_IMAGE_CAPABILITY
from app.blazecore_control.domain.release import BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY
from app.blazecore_replacement.adapters.guard import replacement_switching
from app.core_runtime.domain import outbound_latency
from app.db.core_occupancy import core_slot_available, power_in_flight, switching
from app.db.models import (
    node_agent_blazecore_desired as blaze,
    node_agent_blazecore_profiles as profiles,
    node_agent_registrations as registrations,
    node_agent_xray_desired as xray,
    node_agent_xray_managed_inbounds as managed,
    node_core_commands as commands,
    node_xray_document_sources as sources,
)
from app.nats.node_presence import core_progress, notify_node
from app.xray_control.domain import failed_initial_install
from app.xray_release_install.adapters import available as xray_available

CAPABILITY = "core.runtime.v1"
PROGRESS = "core.progress.v1"
PREPARE = "core.prepare.v1"
PREPARE_CONFIG = "core.prepare-config.v1"
POWER = "core.power.v2"
POWER_ACTIONS = {"disable", "enable", "restart"}
TABLES = {"xray": xray, "blazecore": blaze}
BOOTSTRAP = {"inbounds": [], "outbounds": [{"protocol": "blackhole", "tag": "block"}]}


class Conflict(Exception):
    pass


async def _row(db, table, node):
    query = select(table).where(table.c.node_uuid == node).with_for_update()
    return (await db.execute(query)).mappings().one_or_none()


def blaze_available(row) -> bool:
    if not row or row["status"] != "approved" or not row["last_seen_at"]:
        return False
    last_seen = row["last_seen_at"]
    if last_seen.tzinfo is None:
        last_seen = last_seen.replace(tzinfo=UTC)
    required = {BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, OFFICIAL_IMAGE_CAPABILITY}
    return required <= set(row["capabilities"] or []) and last_seen >= datetime.now(UTC) - timedelta(seconds=90)


async def _lock(db, node, engine, action):
    registration = await _row(db, registrations, node)
    available = xray_available if engine == "xray" else blaze_available
    if not available(registration) or CAPABILITY not in (registration["capabilities"] or []):
        raise Conflict("node_not_ready")
    if action == "latency" and outbound_latency.CAPABILITY not in registration["capabilities"]:
        raise Conflict("latency_unsupported")
    if action == "prepare" and PREPARE not in registration["capabilities"]:
        raise Conflict("prepare_unsupported")
    if action in {"disable", "enable"} and POWER not in registration["capabilities"]:
        raise Conflict("power_unsupported")
    if action != "logs":
        await _check_idle(db, node)
    if engine == "blazecore" and await replacement_switching(db, node):
        raise Conflict("replacement_pending")
    current = await _row(db, TABLES[engine], node)
    if current and current.get("release_install_operation_id"):
        raise Conflict("replacement_pending")
    return current


async def _check_idle(db, node):
    fields = commands.c
    conflict = select(fields.operation).where(
        fields.node_uuid == node, fields.operation.in_({*POWER_ACTIONS, "prepare", "install", "reset"}),
        fields.status.in_(("sent", "pending")), fields.expires_at > time(),
    )
    if await db.scalar(conflict) or await switching(db, node):
        raise Conflict("command_pending")
    for engine, table in TABLES.items():
        query = select(table.c.node_uuid).where(
            table.c.node_uuid == node, power_in_flight(engine, node, table.c.generation),
        )
        if await db.scalar(query):
            raise Conflict("command_pending")


def _confirmed(row, status):
    return bool(row and row["runtime_status"] == status and row["reported_at"]
                and row["generation"] == row["applied_generation"])


async def _install_xray(db, node, expected, artifact, previous):
    if previous and not failed_initial_install(previous) and (not _confirmed(previous, "stopped") or previous["action"] != "stop"):
        raise Conflict("stop_required")
    if not await core_slot_available(db, node, starting_xray=True):
        raise Conflict("occupied")
    values = {"generation": expected + 1, "action": "install", "runtime_status": "pending",
                  "updated_at": datetime.now(UTC), "last_error": None, "reported_at": None}
    values.update(config=BOOTSTRAP, image_version=artifact["version"], source_core_id=None,
                  release_install_image=artifact["image"], release_install_observed_generation=None)
    await _detach_xray(db, node)
    statement = update(xray).where(xray.c.node_uuid == node) if previous else insert(xray).values(node_uuid=node)
    await db.execute(statement.values(**values))


async def _detach_xray(db, node):
    for table in (managed, sources):
        await db.execute(delete(table).where(table.c.node_uuid == node))


async def _request(db, node, engine, action, generation, artifact):
    current = await _lock(db, node, engine, action)
    if generation != (current["generation"] if current else 0):
        raise Conflict("stale_generation")
    if action == "latency":
        return generation, await _latency_target(db, node, engine, current, artifact)
    if action == "prepare":
        return generation + 1, artifact
    if action == "install" and engine == "xray":
        await _install_xray(db, node, generation, artifact, current)
        return generation + 1, artifact
    if action == "reset" and engine == "xray" and current:
        await _reset_xray(db, node, generation + 1)
        return generation + 1, {}
    if action == "enable" and current and current.get("last_error") == "switch_detached":
        raise Conflict("reinstall_required")
    required = "disabled" if action == "enable" else "running"
    if not _confirmed(current, required) or action not in {"logs", *POWER_ACTIONS}:
        raise Conflict("not_running")
    return generation, await _profile_guard(db, node, engine, action, generation)


async def _reset_xray(db, node, generation):
    await _detach_xray(db, node)
    await db.execute(update(xray).where(xray.c.node_uuid == node).values(
        generation=generation, action="reset", config=None, source_core_id=None, release_install_image=None,
        runtime_status="pending", reported_at=None, last_error=None, updated_at=datetime.now(UTC)))


async def _latency_target(db, node, engine, current, request):
    if not _confirmed(current, "running"):
        raise Conflict("not_running")
    generation = current["generation"]
    guard = await _profile_guard(db, node, engine, "latency", generation)
    if engine == "blazecore":
        profile = await _row(db, profiles, node)
        identity = (profile["source_config_id"], profile["source_config_revision"]) if profile else None
    elif current["source_core_id"] is not None:
        identity = (str(current["source_core_id"]), None)
    else:
        source = await _row(db, sources, node)
        identity = (source["config_id"], source["revision"]) if source else None
    if identity != (request["config_id"], request["source_revision"]):
        raise Conflict("configuration_changed")
    return {**guard, "tags": request["tags"], "timeout": request["timeout"]}


async def _profile_guard(db, node, engine, action, generation):
    if engine != "blazecore" or action not in {*POWER_ACTIONS, "latency"}:
        return {}
    profile = await _row(db, profiles, node)
    if not profile:
        return {"revision": 0}
    if (profile["status"] != "applied" or profile["generation"] != generation
            or profile["revision"] != profile["applied_revision"]):
        raise Conflict("profile_pending")
    return {"revision": profile["revision"]}


def _key(node, action):
    return (commands.c.node_uuid == node) & (commands.c.operation == action)


async def enqueue(db, node, engine, action, generation, artifact=None, *, follow=False):
    target, payload = await _request(db, node, engine, action, generation, artifact)
    result = await queue_locked(db, node, engine, action, target, payload, follow)
    await db.commit()
    return result


async def queue_locked(db, node, engine, action, target, payload, follow=False):
    key = _key(node, action)
    previous = (await db.execute(select(commands).where(key).with_for_update())).mappings().first()
    if follow and action == "logs":
        payload = {"follow": True}
        if _live_tail(previous, engine, target):
            return _view(previous)
    if previous and _status(previous) in {"pending", "sent"} and (action == "prepare" or previous["generation"] == target):
        raise Conflict("command_pending")
    lifetime = {"prepare": 300, "install": 300, "latency": 40, "logs": 90 if follow else 15}.get(action, 60)
    values = {"node_uuid": node, "operation": action, "operation_id": str(uuid4()), "generation": target,
                  "engine": engine, "status": "pending", "request": payload, "events": [], "expires_at": int(time()) + lifetime}
    await db.execute(delete(commands).where(key))
    await db.execute(insert(commands).values(**values))
    return _view(values)


def _live_tail(row, engine, generation):
    return (row and row["generation"] == generation and row["engine"] == engine and
            row["operation"] == "logs" and row["request"].get("follow") is True
            and row["status"] in {"sent", "pending", "ok"} and row["expires_at"] > time())


def _status(row):
    if (row["status"] in {"pending", "sent"} or row["operation"] == "prepare") and row["expires_at"] <= time():
        return "expired"
    return row["status"]


def _view(row):
    return {"operation_id": row["operation_id"], "generation": row["generation"], "expires_at": row["expires_at"], "engine": row["engine"],
            "status": _status(row), "events": row["events"]}


async def lookup(db, node, action, operation_id):
    query = select(commands).where(_key(node, action), commands.c.operation_id == operation_id)
    row = (await db.execute(query)).mappings().one_or_none()
    return _view(row) if row else None


async def claim(db, node):
    query = select(commands).where(commands.c.node_uuid == node, commands.c.status == "pending")
    rows = (await db.execute(query)).mappings().all()
    result = []
    for row in rows:
        table = TABLES[row["engine"]]
        generation = await db.scalar(select(table.c.generation).where(table.c.node_uuid == node))
        if row["operation"] == "prepare":
            generation = (generation or 0) + 1
        fresh = generation == row["generation"] and _status(row) == "pending"
        changed = await db.execute(update(commands).where(
            commands.c.operation_id == row["operation_id"], commands.c.status == "pending",
        ).values(status="sent" if fresh else "expired"))
        if changed.rowcount and fresh:
            result.append(row)
    if rows:
        await db.commit()
    return result


LOG_EVENTS = frozenset({
    "started", "listening", "accepted", "rejected", "timeout", "failed", "runtime",
    "threads", "management", "vless", "socks", "ready", "refused", "port_busy", "denied",
    "unreachable", "dns_failed", "handshake_failed", "connection_reset", "config_valid", "config_read",
    "stopping", "reloaded",
})


def _events(events):
    if not isinstance(events, list) or len(events) > 60:
        raise ValueError("Invalid event count")
    for event in events:
        if not isinstance(event, dict) or set(event) != {"time", "level", "event"}:
            raise ValueError("Invalid log record")
        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", str(event["time"])):
            raise ValueError("Invalid log time")
        if event["level"] not in {"info", "warning", "error", "debug"}:
            raise ValueError("Invalid log level")
        if event["event"] not in LOG_EVENTS:
            raise ValueError("Invalid log event")
    return events


def _applied(row, payload):
    if row["operation"] == "reset":
        return {"runtime_status": "stopped", "action": "stop"}
    artifact = row["request"]
    if payload.get("version") != artifact["version"]:
        raise ValueError("Installed version mismatch")
    values = {"runtime_status": "running", "action": "deploy"}
    if payload.get("image") != artifact["image"]:
        raise ValueError("Xray digest mismatch")
    return values


async def _finish(db, row, ok, payload):
    table = TABLES[row["engine"]]
    values = {"reported_at": datetime.now(UTC)}
    if ok:
        values.update(_applied(row, payload), applied_generation=row["generation"])
    else:
        values.update(runtime_status="error", last_error="core_command_failed")
    await db.execute(update(table).where(
        table.c.node_uuid == row["node_uuid"], table.c.generation == row["generation"],
        table.c.action == row["operation"],
    ).values(**values))


async def _receipt_target(db, node, message, payload):
    if message.operation in {"install", "reset", *POWER_ACTIONS}:
        await _row(db, registrations, node)
    query = select(commands).where(_key(node, message.operation),
                                   commands.c.operation_id == payload.get("operation_id")).with_for_update()
    row = (await db.execute(query)).mappings().one_or_none()
    if not row or (row["operation"] in {"logs", "latency"} and row["expires_at"] <= time()):
        return None
    follow = row["status"] == "ok" and _live_tail(row, row["engine"], row["generation"])
    if row["status"] != "sent" and not follow:
        return None
    if message.generation != row["generation"] or message.core_id != row["engine"] + "/default":
        raise ValueError("Core command identity mismatch")
    uncertain = message.operation in {"disable", "enable"} and message.status == "unconfirmed"
    if message.status not in {"ok", "error"} and not uncertain:
        raise ValueError("Invalid command result")
    return row


async def _record_power(db, row):
    table = TABLES[row["engine"]]
    state = "disabled" if row["operation"] == "disable" else "running"
    required = "disabled" if row["operation"] == "enable" else "running"
    matched = await db.execute(update(table).where(
        table.c.node_uuid == row["node_uuid"], table.c.generation == row["generation"],
        table.c.applied_generation == row["generation"], table.c.runtime_status == required,
    ).values(runtime_status=state, reported_at=datetime.now(UTC)))
    return "ok" if matched.rowcount else "error"


def _prepared_matches(row, payload):
    return row["expires_at"] > time() and all(payload.get(k) == row["request"][k] for k in ("image", "version"))


def _command_events(row, status, payload):
    if row["operation"] == "logs":
        return _events(payload.get("events", []))
    if row["operation"] == "latency" and status == "ok":
        return outbound_latency.validated_delays(row["request"]["tags"], payload.get("delays"))
    return []


async def receive_result(db, node, message, payload):
    row = await _receipt_target(db, node, message, payload)
    if not row:
        return
    if message.status == "unconfirmed":
        return "observe"
    events = _command_events(row, message.status, payload)
    if message.operation in {"install", "reset"}:
        await _finish(db, row, message.status == "ok", payload)
    status = message.status
    if status == "ok" and message.operation == "prepare" and not _prepared_matches(row, payload):
        status = "error"
    if status == "ok" and message.operation in POWER_ACTIONS:
        status = await _record_power(db, row)
    await db.execute(update(commands).where(commands.c.operation_id == row["operation_id"]).values(
        status=status, events=events))
    await db.commit()
    await notify_node(node, "logs" if message.operation == "logs" else "runtime")
    if message.operation in {"install", "prepare", *POWER_ACTIONS}:
        await core_progress(node, row["engine"], row["generation"], "changed")


async def _staged(db, node: str, engine: str):
    query = select(commands).where(_key(node, "prepare"), commands.c.engine == engine,
                                   commands.c.status == "ok", commands.c.expires_at > time())
    return (await db.execute(query)).mappings().one_or_none()


async def prepared_release(db, node: str, engine: str, expected: int, review: dict) -> dict | None:
    """A same-engine stop advances the generation once. A cross-engine stop leaves it unchanged."""
    row = await _staged(db, node, engine)
    if not row or expected not in (row["generation"] - 1, row["generation"]):
        return None
    artifact = row["request"]
    if artifact.get("review", {}).get("choice") != review:
        return None
    return artifact


async def prepared_blaze(db, node: str, payload: dict) -> bool:
    row = await _staged(db, node, "blazecore")
    return bool(row and all(row["request"][key] == payload[key] for key in ("image", "version")))


async def fail_preparation(db, row) -> None:
    await db.execute(update(commands).where(
        commands.c.operation_id == row["operation_id"], commands.c.status == "sent",
    ).values(status="error"))
    await db.commit()
    await core_progress(row["node_uuid"], row["engine"], row["generation"], "changed")


async def unconfirmed_install(db, node):
    """Retrieve only a sent command still owned by the pending Xray generation."""
    request, desired = commands.c, xray.c
    query = select(commands).join(xray, desired.node_uuid == request.node_uuid).where(
        request.node_uuid == node, request.engine == "xray", request.operation == "install",
        request.status == "sent", request.generation == desired.generation, desired.action == "install",
        desired.runtime_status == "pending",
    )
    return (await db.execute(query)).mappings().one_or_none()


async def unconfirmed_power(db, node):
    """Observe only a sent change for the same installed generation and prior state."""
    fields = commands.c
    query = select(commands).where(
        fields.node_uuid == node, fields.operation.in_(("disable", "enable")), fields.status == "sent",
    )
    for row in (await db.execute(query)).mappings():
        table = TABLES[row["engine"]]
        required = "disabled" if row["operation"] == "enable" else "running"
        desired = select(table.c.node_uuid).where(
            table.c.node_uuid == node, table.c.generation == row["generation"],
            table.c.applied_generation == row["generation"], table.c.runtime_status == required,
        )
        if await db.scalar(desired):
            yield row


async def resume_switch_reset(db, node):
    """Retry only a matching, idempotent cleanup on a new WSS session."""
    fields = commands.c
    phase = await db.scalar(select(fields.status).where(_key(node, "switch")))
    if phase != "removing":
        return
    generation = select(xray.c.generation).where(xray.c.node_uuid == node, xray.c.action == "reset",
                                                  xray.c.runtime_status == "pending").scalar_subquery()
    await db.execute(update(commands).where(
        _key(node, "reset"), fields.engine == "xray", fields.generation == generation,
        fields.status.in_(("sent", "pending", "expired")),
    ).values(status="pending", expires_at=int(time()) + 60))
    await db.commit()
