"""Bounded command mailbox shared by the API worker and the owning WSS worker."""

import re
from datetime import UTC, datetime, timedelta
from time import time
from uuid import uuid4

from sqlalchemy import delete, insert, select, update

from app.blazecore_control.domain.official import OFFICIAL_IMAGE_CAPABILITY
from app.blazecore_control.domain.release import BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY
from app.blazecore_replacement.adapters.guard import replacement_switching
from app.db.base import begin_immediate_if_sqlite
from app.db.core_occupancy import core_slot_available
from app.db.models import (
    node_agent_blazecore_desired as blaze,
    node_agent_blazecore_profiles as profiles,
    node_agent_registrations as registrations,
    node_agent_xray_desired as xray,
    node_agent_xray_managed_inbounds as managed,
    node_core_commands as commands,
    node_xray_document_sources as sources,
)
from app.xray_release_install.adapters import available as xray_available

CAPABILITY = "core.runtime.v1"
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


async def _lock(db, node, engine):
    await begin_immediate_if_sqlite(db)
    registration = await _row(db, registrations, node)
    available = xray_available if engine == "xray" else blaze_available
    if not available(registration) or CAPABILITY not in (registration["capabilities"] or []):
        raise Conflict("node_not_ready")
    if engine == "blazecore" and await replacement_switching(db, node):
        raise Conflict("replacement_pending")
    current = await _row(db, TABLES[engine], node)
    if current and current.get("release_install_operation_id"):
        raise Conflict("replacement_pending")
    return current


def _confirmed(row, status):
    return bool(row and row["runtime_status"] == status and row["reported_at"]
                and row["generation"] == row["applied_generation"])


async def _install_xray(db, node, expected, artifact, previous):
    if previous and (not _confirmed(previous, "stopped") or previous["action"] != "stop"):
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
    current = await _lock(db, node, engine)
    if generation != (current["generation"] if current else 0):
        raise Conflict("stale_generation")
    if action == "install" and engine == "xray":
        await _install_xray(db, node, generation, artifact, current)
        return generation + 1, artifact
    if action == "reset" and engine == "xray" and current:
        await _detach_xray(db, node)
        await db.execute(update(xray).where(xray.c.node_uuid == node).values(
            generation=generation + 1, action="reset", config=None, source_core_id=None, release_install_image=None,
            runtime_status="pending", reported_at=None, last_error=None, updated_at=datetime.now(UTC)))
        return generation + 1, {}
    if not _confirmed(current, "running") or action not in {"logs", "restart"}:
        raise Conflict("not_running")
    return generation, await _profile_guard(db, node, engine, action, generation)


async def _profile_guard(db, node, engine, action, generation):
    if engine != "blazecore" or action != "restart":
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


async def enqueue(db, node, engine, action, generation, artifact=None):
    target, payload = await _request(db, node, engine, action, generation, artifact)
    key = _key(node, action)
    previous = (await db.execute(select(commands).where(key).with_for_update())).mappings().first()
    if previous and _status(previous) in {"pending", "sent"} and previous["generation"] == target:
        raise Conflict("command_pending")
    lifetime = {"install": 300, "restart": 60, "reset": 60, "logs": 15}[action]
    values = {"node_uuid": node, "operation": action, "operation_id": str(uuid4()), "generation": target,
                  "engine": engine, "status": "pending", "request": payload, "events": [], "expires_at": int(time()) + lifetime}
    await db.execute(delete(commands).where(key))
    await db.execute(insert(commands).values(**values))
    await db.commit()
    return _view(values)


def _status(row):
    if row["status"] in {"pending", "sent"} and row["expires_at"] <= time():
        return "expired"
    return row["status"]


def _view(row):
    return {"operation_id": row["operation_id"], "generation": row["generation"], "engine": row["engine"],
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
        fresh = generation == row["generation"] and _status(row) == "pending"
        changed = await db.execute(update(commands).where(
            commands.c.operation_id == row["operation_id"], commands.c.status == "pending",
        ).values(status="sent" if fresh else "expired"))
        if changed.rowcount and fresh:
            result.append(row)
    if rows:
        await db.commit()
    return result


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
        if event["event"] not in {"started", "listening", "accepted", "rejected", "timeout", "failed", "runtime"}:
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


async def receive_result(db, node, message, payload):
    query = select(commands).where(_key(node, message.operation), commands.c.status == "sent",
                                   commands.c.operation_id == payload.get("operation_id")).with_for_update()
    row = (await db.execute(query)).mappings().one_or_none()
    if not row:
        return
    if message.generation != row["generation"] or message.core_id != row["engine"] + "/default":
        raise ValueError("Core command identity mismatch")
    if message.status not in {"ok", "error"}:
        raise ValueError("Invalid command result")
    events = _events(payload.get("events", [])) if message.operation == "logs" else []
    if message.operation in {"install", "reset"}:
        await _finish(db, row, message.status == "ok", payload)
    await db.execute(update(commands).where(commands.c.operation_id == row["operation_id"]).values(
        status=message.status, events=events))
    await db.commit()
