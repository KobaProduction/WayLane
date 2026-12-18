"""Require one accepted, exact current access set before declaring a replacement ready."""

from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_control.domain.archive import decode_archive_config
from app.blazecore_usage.adapters import BlazeAccessReport, blaze_credential_digest, build_checked_blaze_grants
from app.db.models import node_agent_blazecore_usage as usages
from app.db.tls import tls_presets

from ..domain import Operation

_MAX_OBSERVATION_AGE = timedelta(seconds=35)


@dataclass(frozen=True, slots=True)
class GrantObservation:
    generation: int
    epoch: str
    native_generation: str
    access_revision: str
    sync_id: str | None
    received_at: datetime
    expiring_subjects: tuple[tuple[str, int], ...]

    def active_leases(self, now: datetime) -> dict[str, int]:
        timestamp = int(now.timestamp())
        return {subject: expiry for subject, expiry in self.expiring_subjects if expiry > timestamp}


def observe_grants(generation: int, report: BlazeAccessReport, received_at: datetime) -> GrantObservation:
    # Only the exact accepted WSS report reaches this adapter; the timestamp
    # fences durable evidence written while accepting this particular observation.
    sync_id = str(report.applied_sync_id) if report.applied_sync_id is not None else None
    subjects = tuple((str(row.subscription_uuid), int(row.expires_at))
                     for row in report.subjects if row.expires_at is not None)
    return GrantObservation(generation, str(report.epoch), report.runtime_generation, report.revision,
                            sync_id, received_at, subjects)


def matches_access_observation(op: Operation | None, seen: GrantObservation, now: datetime) -> bool:
    if op is None or op.phase != "reconciling" or not timedelta(0) <= now - seen.received_at <= _MAX_OBSERVATION_AGE:
        return False
    return (seen.generation, seen.epoch, seen.native_generation) == (
        op.result_generation, op.result_epoch, op.result_native_generation,
    )


def matches_serving_archive(op: Operation, row) -> bool:
    if (row is None or row["image"] is not None or not row["reported_at"]
            or row["action"] != "deploy" or row["runtime_status"] != "running"
            or row["generation"] != op.target_generation or row["applied_generation"] != op.target_generation):
        return False
    active = decode_archive_config(row["config"])
    return bool(active and asdict(active.release) == asdict(op.artifact)
                and active.executable_digest == op.executable_digest)


async def _matches_current_certificate(db: AsyncSession, profile, now: datetime) -> bool:
    if not profile["ports"]:
        return True
    certificate = (await db.execute(select(tls_presets.c.revision, tls_presets.c.not_after)
                   .where(tls_presets.c.id == profile["preset_id"]))).one_or_none()
    if certificate is None or certificate.revision != profile["certificate_revision"] or certificate.not_after is None:
        return False
    expiry = certificate.not_after
    return (expiry.replace(tzinfo=UTC) if expiry.tzinfo is None else expiry) > now


async def confirms_current_grants(
    db: AsyncSession, op: Operation, profile, seen: GrantObservation, now: datetime,
) -> bool:
    active_leases = seen.active_leases(now)
    if profile is not None and not await _matches_current_certificate(db, profile, now):
        return False
    if op.baseline.group_id is None:
        return not active_leases
    if profile is None or not op.result_profile_revision:
        return False
    current = await build_checked_blaze_grants(db, op.baseline.node_uuid, op.target_generation, now,
                                               protocols=set(profile["ports"]))
    if current.group_id != op.baseline.group_id or not current.projection.complete:
        return False
    return await _matches_projection(db, op, seen, active_leases, current.projection.grants)


async def _matches_projection(db: AsyncSession, op: Operation, seen: GrantObservation,
                              active: dict[str, int], grants: list[dict]) -> bool:
    projected = {str(grant["subscription_uuid"]): grant for grant in grants}
    if active.keys() != projected.keys():
        return False
    if not projected:
        return True
    if seen.sync_id is None or any(expiry > int(projected[key]["expires_at"]) for key, expiry in active.items()):
        return False
    expected = {key: (expiry, blaze_credential_digest(projected[key])) for key, expiry in active.items()}
    return await _matching_lease_evidence(db, op, seen) == expected


async def _matching_lease_evidence(db: AsyncSession, op: Operation, seen: GrantObservation) -> dict[str, tuple[int, str]]:
    table = usages.c
    statement = select(table.subscription_uuid, table.lease_expires_at, table.confirmed_credential_digest).where(
        table.node_uuid == op.baseline.node_uuid, table.generation == op.target_generation, table.epoch == seen.epoch,
        table.confirmed_profile_revision == op.result_profile_revision, table.issued_profile_revision == op.result_profile_revision,
        table.issued_revision == seen.access_revision, table.issued_sync_id == seen.sync_id,
        table.lease_observed_at >= seen.received_at, table.lease_expires_at == table.issued_expiry,
        table.confirmed_credential_digest == table.issued_credential_digest,
    )
    rows = (await db.execute(statement)).all()
    return {str(subject): (int(expiry), digest) for subject, expiry, digest in rows}
