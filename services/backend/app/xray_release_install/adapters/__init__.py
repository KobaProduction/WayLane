"""Fenced PostgreSQL/SQLite journal and exact adoption of one selected Xray image."""

from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from json import dumps

from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import begin_immediate_if_sqlite
from app.db.core_occupancy import switching
from app.db.models import (
    node_agent_operations as node_ops,
    node_agent_registrations as registry,
    node_agent_xray_desired as desired,
    node_agent_xray_release_installs as journal,
)
from app.db.tls import agent_tls_bindings, tls_presets
from app.node_lifecycle.domain import ACTIVE_STATUSES

from ..domain import CAPABILITY, IMAGE, OBSERVE_CAPABILITY, Artifact, Baseline, Conflict, Operation


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


def available(row, *, now: datetime | None = None) -> bool:
    if row is None or row["status"] != "approved" or not row["last_seen_at"]:
        return False
    current = now or datetime.now(UTC)
    return ({"xray.protobuf.binary", CAPABILITY, OBSERVE_CAPABILITY} <= set(row["capabilities"] or [])
            and _utc(row["last_seen_at"]) >= current - timedelta(seconds=90))


def _running(row) -> bool:
    return bool(row and row["generation"] > 0 and row["generation"] == row["applied_generation"]
                and row["runtime_status"] == "running" and row["action"] != "stop" and row["reported_at"]
                and isinstance(row["config"], dict))


def _record(row) -> Operation:
    return Operation(row["operation_id"], row["actor_id"], row["phase"], Baseline(**row["baseline"]),
                     row["release_id"], Artifact(**row["artifact"]), row["expires_at"], **row["outcome"])


def _fields(op: Operation) -> dict:
    outcome = {name: getattr(op, name) for name in (
        "prepared_fingerprint", "prepared_prior_image", "commit_deadline", "dispatched",
        "result_generation", "result_version", "reason",
    )}
    return {"operation_id": op.operation_id, "actor_id": op.actor_id, "phase": op.phase,
            "baseline": asdict(op.baseline), "release_id": op.release_id, "artifact": asdict(op.artifact),
            "expires_at": op.expires_at, "outcome": outcome}


def _fingerprint(fields: tuple) -> str:
    return sha256(dumps(fields, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()


def _baseline_from_running(node: str, row, tls: tuple[tuple, ...]) -> Baseline:
    pin = row["release_install_image"]
    if pin is not None and not IMAGE.fullmatch(pin):
        raise Conflict("running_baseline_required")
    bindings = tuple((tag, preset) for tag, preset, _ in tls)
    serving = (row["config"], row["action"], row["source_core_id"], row["region"], bindings)
    return Baseline(node, row["generation"], row["image_version"], pin, _fingerprint(serving), _fingerprint(tls))


class SqlInstall:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def registration(self, node: str, *, lock: bool = False):
        columns = registry.c
        query = select(columns.status, columns.capabilities, columns.last_seen_at).where(columns.node_uuid == node)
        if lock:
            query = query.with_for_update()
        return (await self.db.execute(query)).mappings().one_or_none()

    async def _row(self, table, node: str, *, lock: bool):
        query = select(table).where(table.c.node_uuid == node)
        if lock:
            query = query.with_for_update()
        return (await self.db.execute(query)).mappings().one_or_none()

    async def active_runtime(self, node: str) -> tuple[int, str] | None:
        columns = desired.c
        query = select(columns.generation, columns.image_version).where(
            columns.node_uuid == node, columns.generation == columns.applied_generation,
            columns.generation == columns.release_install_observed_generation, columns.runtime_status == "running",
            columns.reported_at.is_not(None), columns.release_install_image.is_not(None),
        )
        row = (await self.db.execute(query)).one_or_none()
        return (row.generation, row.image_version) if row is not None else None

    async def preview_baseline(self, node: str) -> Baseline:
        return await self._baseline(node, lock=False, reservation=None)

    async def lock_baseline(self, node: str, *, reservation: str | None = None) -> Baseline:
        await begin_immediate_if_sqlite(self.db)
        return await self._baseline(node, lock=True, reservation=reservation)

    async def _baseline(self, node: str, *, lock: bool, reservation: str | None) -> Baseline:
        agent = await self.registration(node, lock=lock)
        if lock and await switching(self.db, node):
            raise Conflict("running_baseline_required")
        if agent is None:
            raise Conflict("node_not_registered")
        if not available(agent):
            raise Conflict("node_not_ready")
        running = await self._row(desired, node, lock=lock)
        if not _running(running):
            raise Conflict("running_baseline_required")
        if running["release_install_operation_id"] != reservation:
            raise Conflict("replacement_in_progress")
        if await self._node_lifecycle_pending(node):
            raise Conflict("node_lifecycle_in_progress")
        return _baseline_from_running(node, running, await self._tls_versions(node))

    async def _node_lifecycle_pending(self, node: str) -> bool:
        query = select(node_ops.c.status).where(node_ops.c.node_uuid == node)
        return await self.db.scalar(query) in ACTIVE_STATUSES

    async def _tls_versions(self, node: str) -> tuple[tuple, ...]:
        bind, preset = agent_tls_bindings.c, tls_presets.c
        query = select(bind.inbound_tag, bind.preset_id, preset.revision).select_from(
            agent_tls_bindings.join(tls_presets, bind.preset_id == preset.id),
        ).where(bind.node_uuid == node).order_by(bind.inbound_tag, bind.preset_id)
        return tuple(tuple(row) for row in (await self.db.execute(query)).all())

    async def current(self, node: str, *, lock: bool = False) -> Operation | None:
        row = await self._row(journal, node, lock=lock)
        return _record(row) if row is not None else None

    async def lock_operation(self, node: str) -> Operation | None:
        return await self.current(node, lock=True)

    async def save(self, op: Operation) -> None:
        node = op.baseline.node_uuid
        fields = _fields(op)
        if await self.lock_operation(node) is None:
            await self.db.execute(insert(journal).values(node_uuid=node, **fields))
        else:
            await self.db.execute(update(journal).where(journal.c.node_uuid == node).values(**fields))

    async def _change_reserved(self, op: Operation, prior: str | None, fields: dict[str, object]) -> None:
        columns = desired.c
        query = update(desired).where(
            columns.node_uuid == op.baseline.node_uuid, columns.generation == op.baseline.generation,
            columns.applied_generation == op.baseline.generation, columns.runtime_status == "running",
            columns.release_install_operation_id == prior,
        )
        if (await self.db.execute(query.values(**fields))).rowcount != 1:
            raise Conflict("baseline_changed")

    async def reserve(self, op: Operation) -> None:
        await self._change_reserved(op, None, {"release_install_operation_id": op.operation_id})

    async def release(self, op: Operation) -> None:
        await self._change_reserved(op, op.operation_id, {"release_install_operation_id": None})

    async def adopt(self, op: Operation) -> None:
        now = datetime.now(UTC)
        await self._change_reserved(op, op.operation_id, {
            "generation": op.target_generation, "applied_generation": op.target_generation,
            "image_version": op.artifact.version, "release_install_image": op.artifact.image,
            "release_install_observed_generation": op.target_generation, "release_install_operation_id": None,
            "runtime_status": "running", "last_error": None, "updated_at": now, "reported_at": now,
        })

    async def commit(self) -> None:
        await self.db.commit()
