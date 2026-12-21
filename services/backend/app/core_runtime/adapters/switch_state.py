"""Generation-fenced writes for an in-progress switch. Caller owns the registration lock and commit."""

from datetime import UTC, datetime

from sqlalchemy import delete, insert, update

from app.blazecore_control.adapters import SQLBlazeState
from app.blazecore_control.domain import DesiredChange, OfficialRelease
from app.blazecore_control.domain.official import decode_official_config
from app.blazecore_control.domain.release import valid_managed_config
from app.blazecore_usage.adapters import invalidate_blaze_billing
from app.db.core_occupancy import core_slot_available
from app.xray_admission_projection.adapters import managed_inbound_tags
from app.xray_release_catalog.domain import PACKAGE, PIN, VERSION

from . import node_commands as runtime
from .switch_config import profile_for


def _pending(generation, action):
    return {
        "generation": generation,
        "action": action,
        "runtime_status": "pending",
        "last_error": None,
        "reported_at": None,
        "updated_at": datetime.now(UTC),
    }


async def write(db, table, node, values):
    await db.execute(update(table).where(table.c.node_uuid == node).values(**values))


def selection(engine, desired, data):
    if engine == "xray":
        identity = desired["source_core_id"] or data.get("config_id")
        return str(identity) if identity else None, data.get("revision")
    return data.get("source_config_id"), data.get("source_config_revision")


def validate_origin(source, previous):
    engine = source["engine"]
    data = previous.get("document" if engine == "xray" else "profile") or {}
    identity, revision = selection(engine, previous["desired"], data)
    expected = source.get("profile_revision") if engine == "xray" else source.get("source_config_revision")
    if (identity, revision) != (source.get("config_id"), expected) or data.get("revision") != source.get("profile_revision"):
        raise runtime.Conflict("stale_generation")


async def snapshot(db, node, engine, row):
    if engine == "xray":
        fields = ("config", "source_core_id", "image_version", "release_install_image", "region")
        document = await runtime._row(db, runtime.sources, node)
        return {
            "desired": {k: row[k] for k in fields},
            "tags": await managed_inbound_tags(db, node),
            "detached": row["last_error"] == "switch_detached",
            "document": dict(document) if document else None,
        }
    if not decode_official_config(row["config"]) or not valid_managed_config(row["image"], row["config"]):
        raise runtime.Conflict("unsupported_source")
    profile = await profile_for(db, node)
    skip = {"updated_at", "reported_at", "node_uuid"}
    return {
        "detached": row["last_error"] == "switch_detached",
        "desired": {"image": row["image"], "config": row["config"]},
        "profile": {k: v for k, v in profile.items() if k not in skip} if profile else None,
    }


def pinned_artifact(engine, previous):
    desired = previous["desired"]
    if engine == "xray":
        image = desired["release_install_image"] or ""
        version = desired["image_version"]
        prefix = PACKAGE + "@"
        if not image.startswith(prefix) or not PIN.fullmatch(image[len(prefix):]) or not VERSION.fullmatch(version or ""):
            raise runtime.Conflict("rollback_unavailable")
        return {"image": image, "version": version}
    release = decode_official_config(desired["config"])
    return {
        "image": desired["image"], "version": release.version,
        "review": {"choice": {"id": release.id}, "source_sha": release.source_sha},
    }


async def stop(db, node, engine, generation):
    fields = _pending(generation, "stop")
    if engine == "blazecore":
        fields.update(image=None, config=None)
        await invalidate_blaze_billing(db, node)
    await write(db, runtime.TABLES[engine], node, fields)


async def reuse_stop(db, node, engine):
    """The detached slot already has a confirmed stop/reset at this generation."""
    values = {"action": "stop", "runtime_status": "stopped", "last_error": None}
    if engine == "xray":
        values.update(release_install_image=None)
    else:
        values.update(image=None, config=None)
    await write(db, runtime.TABLES[engine], node, values)


async def install(db, node, engine, generation, artifact, config=None):
    current = await runtime._row(db, runtime.TABLES[engine], node)
    if (current["generation"] if current else 0) != generation:
        raise runtime.Conflict("stale_generation")
    if current and not runtime._confirmed(current, "stopped"):
        raise runtime.Conflict("stop_required")
    if engine == "xray":
        image = {key: artifact[key] for key in ("image", "version")}
        await runtime._install_xray(db, node, generation, image, current)
        await runtime.queue_locked(db, node, engine, "install", generation + 1, image)
        return
    await _install_blaze(db, node, generation, artifact, config, bool(current))


async def _install_blaze(db, node, generation, artifact, config, exists):
    state = SQLBlazeState(db)
    review = artifact["review"]
    release = OfficialRelease(review["choice"]["id"], "v" + artifact["version"], review["source_sha"])
    command = DesiredChange(node, generation, "deploy", artifact["image"], True, release)
    await state.write_desired(command, generation + 1, exists=exists)
    # The explicitly selected document passed preflight. Reapply it through
    # the checked assignment plan even when the previous generation used
    # the same revision. The old profile stays in the rollback snapshot.
    if config:
        await db.execute(delete(runtime.profiles).where(runtime.profiles.c.node_uuid == node))
    await state.retain_configuration(node, generation + 1)
    await invalidate_blaze_billing(db, node)


async def retire(db, node, engine):
    if engine == "blazecore":
        await SQLBlazeState(db).drop_configuration(node)
    else:
        await runtime._detach_xray(db, node)
        await write(db, runtime.xray, node, {"source_core_id": None, "config": None})


async def remove_failed(db, node, engine, generation):
    if engine == "blazecore":
        await stop(db, node, engine, generation)
        return
    await retire(db, node, engine)
    await write(db, runtime.xray, node, {**_pending(generation, "reset"), "release_install_image": None})
    await runtime.queue_locked(db, node, engine, "reset", generation, {})


async def _restore_blaze(db, node, generation, previous):
    await write(db, runtime.blaze, node, {**previous["desired"], **_pending(generation, "deploy")})
    await db.execute(delete(runtime.profiles).where(runtime.profiles.c.node_uuid == node))
    if previous["profile"]:
        await db.execute(
            insert(runtime.profiles).values(node_uuid=node, updated_at=datetime.now(UTC), **previous["profile"])
        )
    await SQLBlazeState(db).retain_configuration(node, generation)


async def restore_document(db, node, previous):
    await runtime._detach_xray(db, node)
    if previous["document"]:
        await db.execute(insert(runtime.sources).values(**previous["document"]))
    if previous["tags"]:
        await db.execute(
            insert(runtime.managed),
            [{"node_uuid": node, "inbound_tag": tag, "created_at": datetime.now(UTC)} for tag in previous["tags"]],
        )


async def restore(db, node, request, generation, mode):
    engine = request["source"]["engine"]
    if not await core_slot_available(db, node, starting_xray=engine == "xray"):
        raise runtime.Conflict("occupied")
    old = request["previous"]
    if mode == "disabled":
        await restore_disabled(db, node, engine, generation - 1, old)
        return "restored"
    if engine == "blazecore":
        await _restore_blaze(db, node, generation, old)
        return "restoring"
    if mode == "reinstall":
        image = pinned_artifact(engine, old)
        await install(db, node, engine, generation - 1, image)
        return "reinstalling"
    await write(db, runtime.xray, node, _pending(generation, "deploy"))
    return "restoring"


async def restore_disabled(db, node, engine, generation, previous):
    """Reuse the confirmed stop generation. Reinstall only after a new explicit operator request."""
    if engine == "xray":
        await restore_document(db, node, previous)
    else:
        await _restore_blaze(db, node, generation, previous)
    await write(db, runtime.TABLES[engine], node, {
        **previous["desired"], "generation": generation, "action": "deploy",
        "runtime_status": "disabled", "last_error": "switch_detached",
        "applied_generation": generation, "reported_at": datetime.now(UTC), "updated_at": datetime.now(UTC),
    })


async def expire(db, node, engine, generation):
    table = runtime.TABLES[engine]
    await db.execute(update(runtime.commands).where(
        runtime.commands.c.node_uuid == node, runtime.commands.c.engine == engine,
        runtime.commands.c.generation == generation, runtime.commands.c.operation.in_(("reset", "install", "disable")),
        runtime.commands.c.status.in_(("sent", "pending")),
    ).values(status="expired"))
    await db.execute(update(table).where(
        table.c.node_uuid == node, table.c.generation == generation,
        table.c.runtime_status.not_in(("disabled", "stopped")),
    ).values(runtime_status="error", last_error="switch_timeout", updated_at=datetime.now(UTC)))
