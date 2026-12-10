"""Private BlazeCore lease reconciliation and diagnostic per-epoch accounting.

The existing authenticated Node WSS is the only transport. The group binding
is explicit; never infer admission from the presence of a subscription UUID.
Commercial counters change only behind an independent explicit accounting gate;
read-only observations remain the default.
"""

import hashlib
import json
import math
import re
from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import UUID

from pydantic import UUID4, BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import begin_immediate_if_sqlite
from app.db.crud.settings import read_blazecore_traffic_accounting
from app.db.models import (
    Admin,
    AdminRole,
    Group,
    Subscription,
    node_agent_blazecore_desired,
    node_agent_blazecore_groups,
    node_agent_blazecore_profiles,
    node_agent_blazecore_usage,
    node_agent_registrations,
    subscriptions_groups_association,
)
from app.node_blazecore_contract import (
    BLAZE_CAPABILITY,
    BLAZE_MANAGEMENT_CAPABILITY,
    blaze_pilot_config,
    valid_blaze_image,
)
from app.node_subscription_desired import enqueue_managed_subscription_changes, subscription_admission_predicates
from app.subscription.entitlements import dev_unpaid_access_enabled

BLAZE_ACCESS_CAPABILITY = "blazecore.access.v1"
MAX_GRANTS = 1024
MAX_EPOCH_SUBJECTS = 4096
LEASE_SECONDS = 90
RENEW_SECONDS = 30
MAX_UINT64 = 2**64 - 1
MAX_TOTAL_BYTES = 2**63 - 1


class BlazeAccountingError(ValueError):
    """An accounting transaction cannot be safely committed."""

DecimalUint64 = Annotated[str, Field(strict=True, pattern=r"^(0|[1-9][0-9]{0,19})$", max_length=20)]


def exact_uint64(value: str) -> str:
    if int(value) > MAX_UINT64:
        raise ValueError("BlazeCore counter exceeds uint64")
    return value


class BlazeAccessSample(BaseModel):
    model_config = ConfigDict(extra="forbid")
    subscription_uuid: UUID4
    expires_at: DecimalUint64 | None
    active_sessions: int = Field(ge=0, le=64)
    uplink: DecimalUint64
    downlink: DecimalUint64

    @field_validator("active_sessions", mode="before")
    @classmethod
    def exact_sessions(cls, value):
        # Protobuf Struct has a double number type. Only integral counts
        # are valid, not strings, booleans or fractional counts.
        if (isinstance(value, bool) or not isinstance(value, (int, float))
                or isinstance(value, float) and (not math.isfinite(value) or not value.is_integer())):
            raise ValueError("invalid BlazeCore session count")
        return value

    @field_validator("uplink", "downlink", "expires_at")
    @classmethod
    def exact_counter(cls, value):
        return exact_uint64(value) if value is not None else None


class BlazeAccessReport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    epoch: UUID4
    revision: DecimalUint64
    runtime_generation: DecimalUint64
    subjects: list[BlazeAccessSample] = Field(max_length=MAX_EPOCH_SUBJECTS)
    applied_sync_id: UUID4 | None = None

    @field_validator("revision", "runtime_generation")
    @classmethod
    def exact_counter(cls, value):
        return exact_uint64(value)

    @model_validator(mode="after")
    def unique_subjects(self):
        if self.runtime_generation == "0" or len({s.subscription_uuid for s in self.subjects}) != len(self.subjects):
            raise ValueError("invalid BlazeCore access snapshot")
        return self


async def lock_running_blaze(db: AsyncSession, node_uuid: str, generation: int, *, transaction_started: bool = False):
    """Lock Node then desired row; use the same order as lifecycle/group writes."""
    if not transaction_started:
        await begin_immediate_if_sqlite(db)
    node = (await db.execute(select(
        node_agent_registrations.c.status, node_agent_registrations.c.capabilities,
    ).where(node_agent_registrations.c.node_uuid == node_uuid).with_for_update())).one_or_none()
    if (not node or node.status != "approved"
            or not {BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY}
            <= set(node.capabilities or [])):
        return None
    row = (await db.execute(select(node_agent_blazecore_desired).where(
        node_agent_blazecore_desired.c.node_uuid == node_uuid).with_for_update())).mappings().one_or_none()
    if (not row or not valid_blaze_image(row["image"]) or row["action"] != "deploy"
            or row["runtime_status"] != "running" or row["generation"] != generation
            or row["applied_generation"] != generation
            or row["config"] != blaze_pilot_config(row["image"])):
        return None
    return row


def blaze_credentials(subject: UUID, settings: dict, protocols: set[str]) -> dict | None:
    """The same normalized credential set is used for admission and export."""
    try:
        key = UUID(str(settings["vless"]["id"]))
    except (ValueError, KeyError, TypeError, AttributeError):
        return None
    if key.version != 4 or subject.version != 4 or key == subject:
        return None
    grant = {"subscription_uuid": str(subject), "credential_uuid": str(key)}
    extras = []
    if "vmess" in protocols:
        try:
            vmess = UUID(str(settings["vmess"]["id"]))
        except (ValueError, KeyError, TypeError, AttributeError):
            vmess = None
        if vmess is not None and vmess.version == 4 and vmess != subject:
            extras.append({"protocol": "vmess", "uuid": str(vmess)})
    if "trojan" in protocols:
        trojan = settings.get("trojan")
        password = trojan.get("password") if isinstance(trojan, dict) else None
        if isinstance(password, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", password) and password != str(subject):
            extras.append({"protocol": "trojan", "password": password})
    if extras:
        grant["credentials"] = extras
    return grant


def blaze_credential_digest(grant: dict) -> str:
    # Includes the high-entropy UUID credential; never expose this digest in
    # the operator API. Expiry is separately correlated to the CAS receipt.
    return hashlib.sha256(json.dumps(
        [grant["subscription_uuid"], grant["credential_uuid"], grant.get("credentials", [])],
        sort_keys=True, separators=(",", ":"),
    ).encode()).hexdigest()


async def build_blaze_grants(db: AsyncSession, node_uuid: str, generation: int, now: datetime,
                             *, protocols: set[str] | None = None) -> list[dict]:
    group_id = await db.scalar(select(node_agent_blazecore_groups.c.group_id).where(
        node_agent_blazecore_groups.c.node_uuid == node_uuid,
        node_agent_blazecore_groups.c.generation == generation,
    ))
    if group_id is None:
        return []
    rows = (await db.execute(
        select(Subscription.uuid, Subscription.proxy_settings, Subscription._expire)
        .select_from(Subscription)
        .join(subscriptions_groups_association,
              subscriptions_groups_association.c.subscription_uuid == Subscription.uuid)
        .join(Group, Group.id == subscriptions_groups_association.c.groups_id)
        .outerjoin(Admin, Admin.id == Subscription.admin_id)
        .outerjoin(AdminRole, AdminRole.id == Admin.role_id)
        .where(Group.id == group_id, Group.is_disabled.is_(False))
        .where(*subscription_admission_predicates(now, allow_dev_unpaid=dev_unpaid_access_enabled()))
        .order_by(Subscription.uuid).limit(MAX_GRANTS + 1)
    )).all()
    # Do not silently truncate an eligible set or choose one of two colliding
    # credentials. A bad group is denied until its configuration is corrected.
    if len(rows) > MAX_GRANTS:
        return []
    grants, seen = [], set()
    extra_seen: set[tuple[str, str]] = set()
    vmess_count = 0
    protocols = protocols or set()
    for subject, settings, expire in rows:
        grant = blaze_credentials(subject, settings, protocols)
        if grant is None:
            continue
        key = grant["credential_uuid"]
        if key in seen:
            return []
        seen.add(key)
        end = now + timedelta(seconds=LEASE_SECONDS)
        if expire is not None:
            if expire.tzinfo is None:
                expire = expire.replace(tzinfo=UTC)
            end = min(end, expire)
        if int(end.timestamp()) <= int(now.timestamp()):
            continue
        grant["expires_at"] = str(int(end.timestamp()))
        for credential in grant.get("credentials", []):
            protocol = credential["protocol"]
            identity = (protocol, credential.get("uuid") or credential.get("password"))
            if identity in extra_seen:
                return []
            extra_seen.add(identity)
            if protocol == "vmess":
                vmess_count += 1
                if vmess_count > 256:
                    return []
        grants.append(grant)
    return grants


async def remember_issued_grants(db: AsyncSession, node_uuid: str, generation: int,
                                 epoch: UUID, grants: list[dict], now: datetime,
                                 *, access_revision: str | None = None,
                                 profile_revision: str | None = None,
                                 sync_id: str | None = None) -> bool:
    """Record authorized subjects and lease intent before delivery, not credentials."""
    if not grants:
        return True
    table = node_agent_blazecore_usage
    existing = set((await db.execute(select(table.c.subscription_uuid).where(
        table.c.node_uuid == node_uuid, table.c.epoch == str(epoch),
    ))).scalars())
    new = [
        dict(node_uuid=node_uuid, epoch=str(epoch), subscription_uuid=UUID(g["subscription_uuid"]),
             generation=generation, uplink="0", downlink="0", issued_at=now)
        for g in grants if UUID(g["subscription_uuid"]) not in existing
    ]
    if len(existing) + len(new) > MAX_EPOCH_SUBJECTS:
        return False
    if new:
        await db.execute(insert(table), new)
    # Exact evidence of which profile/revision a lease belonged to. If the
    # frame is lost, no matching native receipt exists and export stays closed.
    if access_revision is not None:
        if int(access_revision) == MAX_UINT64:
            return False
        for g in grants:
            await db.execute(update(table).where(
                table.c.node_uuid == node_uuid, table.c.epoch == str(epoch),
                table.c.subscription_uuid == UUID(g["subscription_uuid"]),
                table.c.generation == generation,
            ).values(issued_expiry=g["expires_at"], issued_revision=str(int(access_revision) + 1),
                     issued_profile_revision=int(profile_revision) if profile_revision else None,
                     issued_sync_id=sync_id, issued_credential_digest=blaze_credential_digest(g)))
    return True


async def invalidate_blaze_billing(db: AsyncSession, node_uuid: str) -> None:
    """Explicit group/profile/lifecycle transitions reset the billing baseline."""
    table = node_agent_blazecore_usage
    await db.execute(update(table).where(
        table.c.node_uuid == node_uuid, table.c.billing_ready.is_(True),
    ).values(billing_ready=False))


def lease_evidence(previous: dict, report: BlazeAccessReport, sample: BlazeAccessSample, now: datetime) -> dict:
    if sample.expires_at is None:
        return {"lease_expires_at": None, "confirmed_profile_revision": None, "lease_observed_at": None,
                "confirmed_credential_digest": None}
    expected = previous["issued_revision"]
    if expected is not None and int(report.revision) < int(expected):
        return {}  # Earlier report cannot acknowledge a still-in-flight lease.
    if (expected is not None and int(report.revision) == int(expected)
            and (previous["issued_profile_revision"] is None or
                 (report.applied_sync_id is not None and str(report.applied_sync_id) == previous["issued_sync_id"]))
            and sample.expires_at == previous["issued_expiry"]
            and int(sample.expires_at) > int(now.timestamp())):
        return {"lease_expires_at": sample.expires_at,
                "confirmed_profile_revision": previous["issued_profile_revision"], "lease_observed_at": now,
                "confirmed_credential_digest": previous["issued_credential_digest"]}
    return {"lease_expires_at": None, "confirmed_profile_revision": None, "lease_observed_at": None,
                "confirmed_credential_digest": None}


async def charge_blaze_delta(db: AsyncSession, subscription_uuid: UUID, charge: int, now: datetime) -> bool:
    """Atomic technical quota accounting, preserving the Xray lock order."""
    if charge <= 0 or charge > MAX_TOTAL_BYTES:
        raise BlazeAccountingError("BlazeCore counter exceeds accounting bounds")
    used, limit, admin_id = (await db.execute(select(
        Subscription.used_traffic, Subscription.data_limit, Subscription.admin_id,
    ).where(Subscription.uuid == subscription_uuid))).one()
    result = await db.execute(update(Subscription).where(
        Subscription.uuid == subscription_uuid,
        Subscription.used_traffic <= MAX_TOTAL_BYTES - charge,
    ).values(used_traffic=Subscription.used_traffic + charge, online_at=now))
    if result.rowcount != 1:
        raise BlazeAccountingError("BlazeCore subscription counter overflow")
    if admin_id is not None:
        result = await db.execute(update(Admin).where(
            Admin.id == admin_id, Admin.used_traffic <= MAX_TOTAL_BYTES - charge,
        ).values(used_traffic=Admin.used_traffic + charge))
        if result.rowcount != 1:
            raise BlazeAccountingError("BlazeCore administrator counter overflow")
    return bool(limit and limit > 0 and used < limit <= used + charge)


async def record_blaze_report(db: AsyncSession, node_uuid: str, generation: int,
                              report: BlazeAccessReport) -> bool:
    """Per-epoch monotonic snapshots with optional atomic quota accounting."""
    await begin_immediate_if_sqlite(db)
    billing_enabled = (await read_blazecore_traffic_accounting(db, lock=True)).enabled
    subjects = [sample.subscription_uuid for sample in report.subjects]
    # Settings -> Subscription -> Node -> desired -> usage, matching Xray.
    if billing_enabled and db.bind is not None and db.bind.dialect.name != "sqlite":
        await db.execute(select(Subscription.uuid).where(
            Subscription.uuid.in_(subjects)).order_by(Subscription.uuid).with_for_update())
    if await lock_running_blaze(db, node_uuid, generation, transaction_started=True) is None:
        return False
    table = node_agent_blazecore_usage
    rows = {r["subscription_uuid"]: r for r in (await db.execute(select(table).where(
        table.c.node_uuid == node_uuid, table.c.epoch == str(report.epoch),
        table.c.generation == generation,
    ).with_for_update())).mappings()}
    now = datetime.now(UTC)
    owned: dict[UUID, str] = {}
    if billing_enabled:
        p = node_agent_blazecore_profiles
        profile = (await db.execute(select(p).where(
            p.c.node_uuid == node_uuid, p.c.generation == generation,
            p.c.status == "applied", p.c.revision == p.c.applied_revision,
            p.c.epoch == str(report.epoch), p.c.native_generation == report.runtime_generation,
        ))).mappings().one_or_none()
        if profile and profile["ports"]:
            grants = await build_blaze_grants(db, node_uuid, generation, now, protocols=set(profile["ports"]))
            owned = {UUID(g["subscription_uuid"]): blaze_credential_digest(g) for g in grants}
    quota_reached = False
    for sample in report.subjects:
        previous = rows.get(sample.subscription_uuid)
        if previous is None:
            continue
        if (int(sample.uplink) < int(previous["uplink"])
                or int(sample.downlink) < int(previous["downlink"])):
            continue
        evidence = lease_evidence(previous, report, sample, now)
        lease = evidence.get("lease_expires_at", previous["lease_expires_at"])
        confirmed = evidence.get("confirmed_profile_revision", previous["confirmed_profile_revision"])
        eligible = (billing_enabled and sample.subscription_uuid in owned and bool(lease)
                    and int(lease) > int(now.timestamp())
                    and confirmed == profile["revision"]
                    and evidence.get("confirmed_credential_digest", previous["confirmed_credential_digest"])
                    == owned.get(sample.subscription_uuid))
        if eligible and previous["billing_ready"]:
            charge = int(sample.uplink) - int(previous["uplink"]) + int(sample.downlink) - int(previous["downlink"])
            if charge:
                quota_reached = await charge_blaze_delta(db, sample.subscription_uuid, charge, now) or quota_reached
        await db.execute(update(table).where(
            table.c.node_uuid == node_uuid, table.c.epoch == str(report.epoch),
            table.c.subscription_uuid == sample.subscription_uuid,
        ).values(uplink=sample.uplink, downlink=sample.downlink, observed_at=now,
                 billing_ready=eligible, **evidence))
    if quota_reached:
        await enqueue_managed_subscription_changes(db, commit=False)
    await db.commit()
    return True
