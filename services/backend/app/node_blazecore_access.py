"""Private BlazeCore lease reconciliation and diagnostic per-epoch accounting.

The existing authenticated Node WSS is the only transport. The group binding
is explicit; never infer admission from the presence of a subscription UUID.
No traffic sample changes commercial entitlement, quota or billing counters.
"""

import math
from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import UUID

from pydantic import UUID4, BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import begin_immediate_if_sqlite
from app.db.models import (
    Admin, AdminRole, Group, Subscription,
    node_agent_blazecore_desired, node_agent_blazecore_groups,
    node_agent_blazecore_usage, node_agent_registrations,
    subscriptions_groups_association,
)
from app.node_blazecore_contract import (
    BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_STABLE_IMAGE, blaze_pilot_config,
)
from app.node_subscription_desired import subscription_admission_predicates

BLAZE_ACCESS_CAPABILITY = "blazecore.access.v1"
MAX_GRANTS = 1024
MAX_EPOCH_SUBJECTS = 4096
LEASE_SECONDS = 90
RENEW_SECONDS = 30
MAX_UINT64 = 2**64 - 1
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

    @field_validator("revision", "runtime_generation")
    @classmethod
    def exact_counter(cls, value):
        return exact_uint64(value)

    @model_validator(mode="after")
    def unique_subjects(self):
        if self.runtime_generation == "0" or len({s.subscription_uuid for s in self.subjects}) != len(self.subjects):
            raise ValueError("invalid BlazeCore access snapshot")
        return self


async def lock_running_blaze(db: AsyncSession, node_uuid: str, generation: int):
    """Lock Node then desired row; use the same order as lifecycle/group writes."""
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
    if (not row or row["image"] != BLAZE_STABLE_IMAGE or row["action"] != "deploy"
            or row["runtime_status"] != "running" or row["generation"] != generation
            or row["applied_generation"] != generation
            or row["config"] != blaze_pilot_config(BLAZE_STABLE_IMAGE)):
        return None
    return row


async def build_blaze_grants(db: AsyncSession, node_uuid: str, generation: int, now: datetime) -> list[dict]:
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
        .where(*subscription_admission_predicates(now))
        .order_by(Subscription.uuid).limit(MAX_GRANTS + 1)
    )).all()
    # Do not silently truncate an eligible set or choose one of two colliding
    # credentials. A bad group is denied until its configuration is corrected.
    if len(rows) > MAX_GRANTS:
        return []
    grants, seen = [], set()
    for subject, settings, expire in rows:
        try:
            key = UUID(str(settings["vless"]["id"]))
        except (ValueError, KeyError, TypeError, AttributeError):
            continue
        if key.version != 4 or subject.version != 4 or key == subject:
            continue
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
        grants.append({"subscription_uuid": str(subject), "credential_uuid": str(key),
                       "expires_at": str(int(end.timestamp()))})
    return grants


async def remember_issued_grants(db: AsyncSession, node_uuid: str, generation: int,
                                 epoch: UUID, grants: list[dict], now: datetime) -> bool:
    """Record authorized subjects before delivery, not credentials or billing."""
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
    return True


async def record_blaze_report(db: AsyncSession, node_uuid: str, generation: int,
                              report: BlazeAccessReport) -> bool:
    """Per-epoch monotonic snapshots from issued subjects; no float conversion."""
    if await lock_running_blaze(db, node_uuid, generation) is None:
        return False
    table = node_agent_blazecore_usage
    rows = {r["subscription_uuid"]: r for r in (await db.execute(select(table).where(
        table.c.node_uuid == node_uuid, table.c.epoch == str(report.epoch),
        table.c.generation == generation,
    ).with_for_update())).mappings()}
    now = datetime.now(UTC)
    for sample in report.subjects:
        previous = rows.get(sample.subscription_uuid)
        if previous is None:
            continue
        if (int(sample.uplink) < int(previous["uplink"])
                or int(sample.downlink) < int(previous["downlink"])):
            continue
        if (previous["observed_at"] is not None and sample.uplink == previous["uplink"]
                and sample.downlink == previous["downlink"]):
            continue
        await db.execute(update(table).where(
            table.c.node_uuid == node_uuid, table.c.epoch == str(report.epoch),
            table.c.subscription_uuid == sample.subscription_uuid,
        ).values(uplink=sample.uplink, downlink=sample.downlink, observed_at=now))
    await db.commit()
    return True
