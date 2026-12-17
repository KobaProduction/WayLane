"""One pending preflight per node, shared by API and binary control workers."""

import json
import time
from datetime import UTC, datetime
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import delete, insert, select, update

from app.core_configs_catalog import repository
from app.core_configs_catalog.document import encode_source, is_document_source, project_record, read_source
from app.core_configs_catalog.preset_bindings import compiled_saved_entries
from app.db.editor_history import snapshot
from app.db.models import blazecore_apply_plans as plans, core_editor_history as history
from app.node_blazecore_access import lock_running_blaze
from app.node_blazecore_native import validate_document_entries
from app.node_blazecore_profile import PROFILE_ERRORS, document_profile_payload
from app.operation.tls_presets import decrypt_private_key, encrypt_private_key


_PREVIEW_STATES = ("checking", "ready")
_PREVIEW_TTL_SECONDS = 120


def reject_legacy_profile(profile) -> None:
    if repository.legacy_profile_blocks_document_swap(profile):
        raise HTTPException(409, "An existing legacy BlazeCore profile cannot be replaced by Hot Swap")


async def candidate(db, profile, entries, revision):
    validate_document_entries(entries, profile["ports"] if profile else {})
    return await document_profile_payload(db, {**(profile or {"ports": {}, "host": None}), "revision": revision + 1,
                                      "encrypted_native_config": encode_source(entries)})


async def remember_active(db, profile):
    """Keep only the last proven compiled profile. Never archive a rejected candidate."""
    if (not profile or profile["status"] != "applied" or profile["applied_revision"] != profile["revision"]
            or not is_document_source(profile["encrypted_native_config"])):
        return
    document = "node:" + profile["node_uuid"]
    await db.execute(delete(history).where(history.c.document == document))
    if not profile["source_config_id"]:
        return
    data = {field: profile[field] for field in ("generation", "source_config_revision", "source_config_id",
                                              "encrypted_native_config", "encrypted_xhttp_publications")}
    blob = encrypt_private_key(json.dumps({"document": document, "revision": profile["revision"], "data": data}))
    await db.execute(insert(history).values(document=document, revision=profile["revision"],
                                           blaze_id=profile["source_config_id"], created_at=datetime.now(UTC),
                                           ciphertext=blob))


async def previous_profile(db, node, config_id, generation, revision):
    saved = await snapshot(db, "node:" + node, revision)
    if (not saved or saved["generation"] != generation or saved["source_config_id"] != config_id
            or not is_document_source(saved["encrypted_native_config"])):
        raise HTTPException(409, "Previous profile is no longer available")
    return saved


async def reject_queued(db, node, generation):
    """Call after taking the shared Node/desired lock, before any profile mutation."""
    queued = await db.scalar(select(plans.c.operation_id).where(
        plans.c.node_uuid == node, plans.c.generation == generation, plans.c.status == "queued",
    ).with_for_update())
    if queued:
        raise HTTPException(409, "A confirmed BlazeCore apply is already queued for this Node")


def _preview_expired(row):
    return row["status"] in _PREVIEW_STATES and row["expires"] < int(time.time())


async def prepare(db, config_id, body):
    node = str(body.node_uuid)
    if await lock_running_blaze(db, node, body.expected_generation) is None:
        raise HTTPException(409, "Node generation changed")
    await reject_queued(db, node, body.expected_generation)
    profile = await repository.node_snapshot(db, node)
    reject_legacy_profile(profile)
    targets = await repository.assignment_targets(db)
    if not any(t["node_uuid"] == node and t["profile_revision"] == body.expected_profile_revision for t in targets):
        raise HTTPException(409, "Node unavailable or unsupported")
    source = await repository.saved_row(db, config_id)
    if not source or source["revision"] != body.expected_config_revision:
        raise HTTPException(409, "Configuration changed")
    if not is_document_source(source["encrypted_native_config"]):
        raise HTTPException(409, "Hot Swap requires a modern BlazeCore JSON v1 document")
    rollback = getattr(body, "rollback_revision", None)
    if rollback:
        if not profile or profile["source_config_id"] != config_id:
            raise HTTPException(409, "Assignment changed")
        saved = await previous_profile(db, node, config_id, body.expected_generation, rollback)
        entries = project_record(read_source(saved["encrypted_native_config"]))
    else:
        entries = await compiled_saved_entries(db, source, document_v1=True)
    payload = await candidate(db, profile, entries, body.expected_profile_revision)
    operation = str(uuid4())
    now = int(time.time())
    await db.execute(delete(plans).where(plans.c.node_uuid == node))
    await db.execute(insert(plans).values(
        node_uuid=node, operation_id=operation, config_id=config_id, config_revision=source["revision"],
        profile_revision=body.expected_profile_revision, generation=body.expected_generation, expires=now + _PREVIEW_TTL_SECONDS,
        status="checking", receipt={"rollback_revision": rollback}, candidate=encrypt_private_key(json.dumps(payload, allow_nan=False)),
    ))
    await db.commit()
    return {"operation_id": operation, "status": "checking"}


async def lookup(db, config_id, operation):
    plan = (await db.execute(select(plans).where(plans.c.config_id == config_id,
                                                plans.c.operation_id == operation))).mappings().one_or_none()
    if not plan or _preview_expired(plan):
        raise HTTPException(409, "Plan expired or superseded")
    return {"operation_id": operation, "status": plan["status"], **(plan["receipt"] or {})}


async def replay(db, config_id, body):
    # A retry may arrive after the node acknowledgement or a lost HTTP response.
    row = (await db.execute(select(plans).where(
        plans.c.operation_id == str(body.operation_id), plans.c.node_uuid == str(body.node_uuid),
        plans.c.config_id == config_id, plans.c.config_revision == body.expected_config_revision,
        plans.c.profile_revision == body.expected_profile_revision, plans.c.generation == body.expected_generation,
        plans.c.status.in_(("queued", "applied", "error")), plans.c.candidate.is_(None) | (plans.c.status == "queued"),
    ))).mappings().one_or_none()
    if row:
        return {"generation": row["generation"], "revision": row["profile_revision"] + 1,
                "status": "pending" if row["status"] == "queued" else row["status"]}


async def consume(db, node, operation, profile, entries, config_id, config_revision, generation, revision):
    reject_legacy_profile(profile)
    plan = (await db.execute(select(plans).where(
        plans.c.node_uuid == node, plans.c.operation_id == operation, plans.c.status == "ready",
        plans.c.config_id == config_id, plans.c.config_revision == config_revision,
        plans.c.profile_revision == revision, plans.c.generation == generation,
        plans.c.expires >= int(time.time()),
    ).with_for_update())).mappings().one_or_none()
    targets = await repository.assignment_targets(db)
    if not any(t["node_uuid"] == node and t["generation"] == generation
               and t["profile_revision"] == revision for t in targets):
        raise HTTPException(409, "Node capability or assignment changed")
    if not plan or json.loads(decrypt_private_key(plan["candidate"])) != await candidate(db, profile, entries, revision):
        raise HTTPException(409, "Preflight expired or candidate changed")
    rollback = plan["receipt"].get("rollback_revision")
    if rollback:
        saved = await previous_profile(db, node, config_id, generation, rollback)
        config_revision = saved["source_config_revision"]
    await remember_active(db, profile)
    await db.execute(update(plans).where(plans.c.operation_id == operation).values(status="queued"))
    return config_revision


async def pending(db, node, generation):
    row = (await db.execute(select(plans).where(
        plans.c.node_uuid == node, plans.c.generation == generation,
    ))).mappings().one_or_none()
    return row if row and not _preview_expired(row) else None


async def finish(db, node, generation, revision, status, error_code=None, *, epoch=None, native_generation=None):
    # The caller owns the Node/desired lock. Keep the public receipt until a
    # later preflight supersedes this row, regardless of the initial preview TTL.
    where = (
        plans.c.node_uuid == node, plans.c.generation == generation,
        plans.c.profile_revision == revision - 1, plans.c.status == "queued",
    )
    row = (await db.execute(select(plans.c.receipt).where(*where))).one_or_none()
    if row is None:
        return
    receipt = dict(row.receipt or {})
    if error_code:
        receipt["error_code"] = error_code
    if status == "applied" and epoch is not None and native_generation is not None:
        receipt.update(epoch=str(epoch), native_generation=native_generation)
    await db.execute(update(plans).where(*where).values(status=status, candidate=None, receipt=receipt))


_RECEIPT_SECTIONS = (
    "inbounds", "outbounds", "routing", "groups", "settings", "certificates",
    "chains", "dns", "rule_sets", "probes",
)


def _preflight_changes(data: dict) -> dict:
    reported = data.get("sections", [])
    objects = data.get("objects", [])
    if (not isinstance(reported, list) or len(reported) > 32
            or any(not isinstance(section, str) for section in reported)
            or not isinstance(objects, list) or len(objects) > 256):
        raise ValueError("Invalid change inventory")
    claimed = set(reported)
    sections = [name for name in _RECEIPT_SECTIONS if name in claimed]
    accepted = []
    for item in objects:
        if not isinstance(item, dict):
            raise ValueError("Invalid change inventory")
        section, name, operation = item.get("section"), item.get("name"), item.get("operation")
        if (not isinstance(section, str) or section not in claimed or not isinstance(name, str)
                or not name or operation not in ("added", "removed", "changed")):
            raise ValueError("Invalid change inventory")
        if section in sections and len(name) <= 128:
            accepted.append({"section": section, "name": name, "operation": operation})
    return {"sections": sections, "objects": accepted}


def _preflight_receipt(data: dict) -> tuple[str, dict]:
    if "error_code" in data:
        error = data["error_code"]
        if (not isinstance(error, str) or error not in PROFILE_ERRORS
                or any(field in data for field in ("mode", "epoch", "native_generation"))):
            raise ValueError("Invalid preflight receipt")
        return "error", {"error_code": error}
    mode, epoch, native = (data.get(field) for field in ("mode", "epoch", "native_generation"))
    disruptive = data.get("disruptive", True)
    if (mode not in ("unchanged", "swap") or not isinstance(epoch, str) or len(epoch) != 36
            or not isinstance(disruptive, bool) or not isinstance(native, str)
            or not native.isascii() or not native.isdecimal() or len(native) > 20
            or native.startswith("0") or int(native) > 2**64 - 1):
        raise ValueError("Invalid plan response")
    return "ready", {
        "mode": mode, "epoch": str(UUID(epoch)), "native_generation": native,
        "disruptive": disruptive, **_preflight_changes(data),
    }


async def receive(db, node, generation, data):
    operation = data.get("operation_id")
    if not isinstance(operation, str) or len(operation) != 36 or str(UUID(operation)) != operation:
        raise ValueError("Invalid preflight receipt")
    status, receipt = _preflight_receipt(data)
    stored = await db.scalar(select(plans.c.receipt).where(
        plans.c.node_uuid == node, plans.c.generation == generation, plans.c.operation_id == operation))
    if stored and stored.get("rollback_revision"):
        receipt["rollback_revision"] = stored["rollback_revision"]
    await db.execute(update(plans).where(
        plans.c.node_uuid == node, plans.c.generation == generation,
        plans.c.operation_id == operation, plans.c.status == "checking",
    ).values(status=status, receipt=receipt))
    await db.commit()
