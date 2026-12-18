"""Locks and persists one operation slot, independent from the serving generation."""

from dataclasses import asdict, replace
from datetime import UTC, datetime, timedelta

from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_control.domain.archive import decode_archive_config, encode_archive_config
from app.blazecore_control.domain.release import BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, valid_managed_config
from app.blazecore_grants.domain import BLAZE_ACCESS_CAPABILITY
from app.blazecore_profile.domain import BLAZE_PROFILE_CAPABILITY
from app.blazecore_usage.adapters import invalidate_blaze_billing
from app.db.base import begin_immediate_if_sqlite
from app.db.models import (
    Group,
    blazecore_apply_plans as plans,
    node_agent_blazecore_desired as desired,
    node_agent_blazecore_groups as bindings,
    node_agent_blazecore_profiles as profiles,
    node_agent_blazecore_replacements as journal,
    node_agent_registrations as registrations,
)
from app.db.tls import tls_presets

from ..domain import (
    ACTIVATION,
    ARCHIVE_CAPABILITY,
    CAPABILITY,
    Artifact,
    Baseline,
    Conflict,
    Operation,
    Report,
    baseline_payload,
    delivery_state,
)
from .grant_reconciliation import (
    GrantObservation,
    confirms_current_grants,
    matches_access_observation,
    matches_serving_archive,
)


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


def available(row, *, activation: bool = False) -> bool:
    if not row or row["status"] != "approved" or not row["last_seen_at"]:
        return False
    capabilities = {BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, ARCHIVE_CAPABILITY, CAPABILITY}
    if activation:
        capabilities.update({ACTIVATION, BLAZE_ACCESS_CAPABILITY, BLAZE_PROFILE_CAPABILITY})
    freshness_floor = datetime.now(UTC) - timedelta(seconds=90)
    return capabilities <= set(row["capabilities"] or []) and _utc(row["last_seen_at"]) >= freshness_floor


def _running(row) -> bool:
    return bool(row and row["action"] == "deploy" and row["runtime_status"] == "running"
                and row["reported_at"] and row["generation"] == row["applied_generation"]
                and valid_managed_config(row["image"], row["config"]))


def _applied(profile, generation: int) -> bool:
    return (profile is None or (profile["status"] == "applied" and profile["generation"] == generation
            and profile["revision"] == profile["applied_revision"] and bool(profile["epoch"])
            and bool(profile["native_generation"])))


def _record(row) -> Operation:
    stored = row["outcome"]
    outcome = {**stored, "confirm_delivery": delivery_state(row["phase"], stored)}
    return Operation(row["operation_id"], row["actor_id"], row["phase"], Baseline(**row["baseline"]),
                     Artifact(**row["artifact"]), row["expires_at"], **outcome)


def _fields(op: Operation) -> dict:
    outcome = {name: getattr(op, name) for name in (
        "reason", "prepared_fingerprint", "executable_digest", "result_generation", "result_profile_revision",
        "result_epoch", "result_native_generation", "commit_deadline", "confirm_delivery",
    )}
    return {"operation_id": op.operation_id, "actor_id": op.approver_id, "phase": op.phase, "outcome": outcome,
            "baseline": baseline_payload(op.baseline), "artifact": asdict(op.artifact), "expires_at": op.expires_at}


class SqlReplacement:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def registration(self, node: str, *, lock: bool = False):
        columns = registrations.c
        query = select(columns.status, columns.capabilities, columns.last_seen_at).where(columns.node_uuid == node)
        if lock:
            query = query.with_for_update()
        return (await self.db.execute(query)).mappings().one_or_none()

    async def _row(self, table, node: str, *, lock: bool):
        query = select(table).where(table.c.node_uuid == node)
        if lock:
            query = query.with_for_update()
        return (await self.db.execute(query)).mappings().one_or_none()

    async def lock_baseline(self, node: str, *, activation: bool = False) -> Baseline:
        await begin_immediate_if_sqlite(self.db)
        return await self._serving_baseline(node, activation=activation, lock=True)

    async def preview_baseline(self, node: str) -> Baseline:
        return await self._serving_baseline(node, activation=True, lock=False)

    async def _serving_baseline(self, node: str, *, activation: bool, lock: bool) -> Baseline:
        agent = await self.registration(node, lock=lock)
        if agent is None:
            raise Conflict("node_not_registered")
        if not available(agent, activation=activation):
            raise Conflict("activation_unavailable" if activation else "node_not_ready")
        running = await self._row(desired, node, lock=lock)
        if not _running(running):
            raise Conflict("running_baseline_required")
        generation = running["generation"]
        profile = await self._row(profiles, node, lock=lock)
        if not _applied(profile, generation):
            raise Conflict("applied_profile_required")
        await self._require_disjoint_plan(node, activation)
        group = await self._bound_group(node, generation, lock=lock)
        if group is not None and (profile is None or not profile["ports"]):
            raise Conflict("applied_profile_required")
        return await self._baseline(node, running, profile, group)

    async def _require_disjoint_plan(self, node: str, activation: bool) -> None:
        if activation:
            phase = await self.db.scalar(select(plans.c.status).where(plans.c.node_uuid == node))
            if phase == "queued":
                raise Conflict("profile_apply_in_progress")

    async def _bound_group(self, node: str, generation: int, *, lock: bool) -> int | None:
        binding = await self._row(bindings, node, lock=lock)
        if binding is None:
            return None
        enabled = await self.db.scalar(select(Group.id).where(Group.id == binding["group_id"], Group.is_disabled.is_(False)))
        if binding["generation"] != generation or enabled is None:
            raise Conflict("group_binding_changed")
        return binding["group_id"]

    async def _baseline(self, node: str, running, profile, group: int | None) -> Baseline:
        profile = profile or {}
        preset = profile.get("preset_id")
        certificate = profile.get("certificate_revision")
        if preset is not None:
            current = await self.db.scalar(select(tls_presets.c.revision).where(tls_presets.c.id == preset))
            if current is None or current != certificate:
                raise Conflict("certificate_changed")
        return Baseline(node, running["generation"], running["image"], profile.get("revision", 0),
                        _optional_str(profile.get("source_config_id")), profile.get("source_config_revision"),
                        _optional_str(preset), certificate, group, profile.get("epoch"), profile.get("native_generation"),
                        **_prior_archive_fields(running))

    async def current(self, node: str, *, lock: bool = False) -> Operation | None:
        row = await self._row(journal, node, lock=lock)
        return _record(row) if row is not None else None

    async def save(self, op: Operation) -> None:
        node = op.baseline.node_uuid
        fields = _fields(op)
        if await self.current(node, lock=True) is None:
            await self.db.execute(insert(journal).values(node_uuid=node, **fields))
        else:
            await self.db.execute(update(journal).where(journal.c.node_uuid == node).values(**fields))

    async def commit(self) -> None:
        await self.db.commit()

    async def adopt(self, op: Operation, report: Report) -> None:
        node = op.baseline.node_uuid
        was = op.baseline.generation
        generation = op.target_generation
        config = encode_archive_config(asdict(op.artifact), report.executable_digest)
        now = datetime.now(UTC)
        changed = await self.db.execute(update(desired).where(desired.c.node_uuid == node, desired.c.generation == was)
                                        .values(generation=generation, applied_generation=generation, config=config, image=None,
                                                runtime_status="running", last_error=None, updated_at=now, reported_at=now))
        if changed.rowcount != 1:
            raise Conflict("baseline_changed")
        await self._adopt_profile(op, report, now)
        await invalidate_blaze_billing(self.db, node)

    async def _adopt_profile(self, op: Operation, report: Report, now: datetime) -> None:
        node, generation = op.baseline.node_uuid, op.target_generation
        if op.baseline.profile_revision:
            changed = await self.db.execute(update(profiles).where(profiles.c.node_uuid == node,
                profiles.c.generation == op.baseline.generation, profiles.c.revision == op.baseline.profile_revision)
                .values(generation=generation, epoch=report.runtime_epoch, native_generation=report.native_generation,
                        updated_at=now, reported_at=now))
            if changed.rowcount != 1:
                raise Conflict("baseline_changed")
        if op.baseline.group_id is not None:
            changed = await self.db.execute(update(bindings).where(bindings.c.node_uuid == node,
                bindings.c.generation == op.baseline.generation, bindings.c.group_id == op.baseline.group_id)
                .values(generation=generation))
            if changed.rowcount != 1:
                raise Conflict("baseline_changed")

    async def finish_access(self, node: str, seen: GrantObservation) -> None:
        await begin_immediate_if_sqlite(self.db)
        if not available(await self.registration(node, lock=True), activation=True):
            return
        serving = await self._row(desired, node, lock=True)
        op = await self.current(node, lock=True)
        now = datetime.now(UTC)
        if op is None or not matches_access_observation(op, seen, now) or not matches_serving_archive(op, serving):
            return
        profile = await self._row(profiles, node, lock=True)
        if not _applied(profile, op.target_generation) or _profile_markers(profile) != _receipt_markers(op):
            return
        if await self._bound_group(node, op.target_generation, lock=True) != op.baseline.group_id:
            return
        if await confirms_current_grants(self.db, op, profile, seen, now):
            await self.save(replace(op, phase="running"))
            await self.commit()


def _prior_archive_fields(running) -> dict[str, str]:
    if running["image"] is not None:
        return {}
    archive = decode_archive_config(running["config"])
    if archive is None:
        raise Conflict("invalid_prior_artifact")
    release = archive.release
    return {"prior_archive_digest": release.archive_digest, "prior_archive_version": release.version,
            "prior_launcher_image": release.launcher_image, "prior_executable_digest": archive.executable_digest}


def _optional_str(value) -> str | None:
    return None if value is None else str(value)


def _profile_markers(profile) -> tuple:
    if profile is None:
        return (0, None, None)
    return (profile["revision"], profile["epoch"], profile["native_generation"])


def _receipt_markers(op: Operation) -> tuple:
    if op.result_profile_revision == 0:
        return (0, None, None)
    return (op.result_profile_revision, op.result_epoch, op.result_native_generation)
