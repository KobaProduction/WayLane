"""Private BlazeCore lease reconciliation and diagnostic per-epoch accounting.

The existing authenticated Node WSS is the only transport. The group binding
is explicit; never infer admission from the presence of a subscription UUID.
Traffic counters require a confirmed grant.
"""

import hashlib
import json
import math
from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from pydantic import UUID4, BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import bindparam, func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_control.domain.release import (
    BLAZE_CAPABILITY,
    BLAZE_MANAGEMENT_CAPABILITY,
    valid_managed_config,
)
from app.blazecore_grants import domain as grant_policy
from app.blazecore_grants.application import BoundGrantProjection, build_checked_grants, build_grants
from app.blazecore_peer_usage.adapters import apply_peer_usage
from app.blazecore_usage.application import reconcile_scopes, reconcile_usage
from app.blazecore_usage.domain import Observation, SampleDecision, UsageSample, UsageSnapshot, observed_lease
from app.db.core_occupancy import power_in_flight, switching
from app.db.models import (
    Admin,
    AdminRole,
    Group,
    Subscription,
    node_agent_blazecore_desired,
    node_agent_blazecore_groups,
    node_agent_blazecore_peer_hours,
    node_agent_blazecore_profiles,
    node_agent_blazecore_scope_cursors,
    node_agent_blazecore_totals,
    node_agent_blazecore_usage,
    node_agent_blazecore_usage_hours,
    node_agent_registrations,
    subscriptions_groups_association,
)
from app.db.subscription_admission import subscription_admission_predicates
from app.db.subscription_reconcile import mark_reconcile_intent
from app.nats.subscription_traffic import traffic_committed

blaze_credentials = grant_policy.blaze_credentials
BLAZE_ACCESS_CAPABILITY = grant_policy.BLAZE_ACCESS_CAPABILITY
MAX_GRANTS = grant_policy.MAX_GRANTS
LEASE_SECONDS = grant_policy.LEASE_SECONDS
MAX_EPOCH_SUBJECTS = 4096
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


PeerId = Annotated[str, Field(strict=True, pattern=r"^[a-f0-9]{32}$")]
PeerRow = tuple[PeerId, DecimalUint64, DecimalUint64, DecimalUint64]
SCOPED_USAGE = "blazecore.inbound-usage.v1"


class BlazeScopeReport(BaseModel):
    usage: list[tuple[UUID4, DecimalUint64, DecimalUint64, DecimalUint64]] = Field(default_factory=list, max_length=4096)

    @field_validator("usage")
    @classmethod
    def validate_usage(cls, rows):
        if len({row[0] for row in rows}) != len(rows):
            raise ValueError("Duplicate scoped subject")
        for _, up, down, expiry in rows:
            for counter in (up, down, expiry):
                exact_uint64(counter)
        return rows

    model_config = ConfigDict(extra="forbid")
    revision: DecimalUint64
    active: int = Field(ge=0, le=MAX_EPOCH_SUBJECTS)
    applied_sync_id: UUID4 | None = None

    @field_validator("revision")
    @classmethod
    def exact_counter(cls, value):
        return exact_uint64(value)


ScopeTag = Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")]


class BlazeAccessReport(BaseModel):
    peer_traffic_ready: bool = Field(default=False, strict=True)
    peer_usage_gap: bool = Field(default=False, strict=True)
    peer_usage: list[PeerRow] | None = Field(default=None, max_length=2 * MAX_EPOCH_SUBJECTS)
    peer_document_revision: str | None = Field(default=None, pattern=r"^[1-9][0-9]{0,9}$")
    peer_sync_id: UUID4 | None = None
    peer_profile_revision: str | None = Field(default=None, pattern=r"^[1-9][0-9]{0,9}$")
    scopes: dict[ScopeTag, BlazeScopeReport] | None = Field(default=None, max_length=63)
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

    @property
    def can_meter_peers(self) -> bool:
        return self.peer_traffic_ready and not self.peer_usage_gap

    @field_validator("peer_usage")
    @classmethod
    def validate_peers(cls, rows):
        seen = set()
        for _, detail, up, down in rows or ():
            if detail == "0" or detail in seen:
                raise ValueError("Invalid tunnel counter ID")
            seen.add(detail)
            for value in (detail, up, down):
                exact_uint64(value)
        return rows

    @model_validator(mode="after")
    def unique_subjects(self):
        if self.peer_usage_gap and self.peer_usage is not None:
            raise ValueError("Inconsistent tunnel coverage")
        if (self.peer_usage is not None or self.peer_usage_gap) and not self.peer_sync_id:
            raise ValueError("Missing peer receipt")
        if sum(len(s.usage) for s in (self.scopes or {}).values()) > MAX_EPOCH_SUBJECTS:
            raise ValueError("Too many scoped counters")
        if (self.peer_sync_id is None) != (self.peer_profile_revision is None):
            raise ValueError("Incomplete peer receipt")
        if self.runtime_generation == "0" or len({s.subscription_uuid for s in self.subjects}) != len(self.subjects):
            raise ValueError("invalid BlazeCore access snapshot")
        return self


async def lock_running_blaze(
    db: AsyncSession, node_uuid: str, generation: int, *, editing: bool = False,
):
    """Lock Node then desired row; use the same order as lifecycle/group writes."""
    node = (await db.execute(select(
        node_agent_registrations.c.status, node_agent_registrations.c.capabilities,
    ).where(node_agent_registrations.c.node_uuid == node_uuid).with_for_update())).one_or_none()
    if (not node or node.status != "approved"
            or not {BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY}
            <= set(node.capabilities or [])):
        return None
    if editing and (await switching(db, node_uuid)
                    or await db.scalar(select(power_in_flight("blazecore", node_uuid, generation)))):
        return None
    row = (await db.execute(select(node_agent_blazecore_desired).where(
        node_agent_blazecore_desired.c.node_uuid == node_uuid).with_for_update())).mappings().one_or_none()
    if (not row or row["action"] != "deploy"
            or row["runtime_status"] != "running" or row["generation"] != generation
            or row["applied_generation"] != generation
            or not valid_managed_config(row["image"], row["config"])):
        return None
    return row


def blaze_credential_digest(grant: dict) -> str:
    # Includes the high-entropy UUID credential; never expose this digest in
    # the operator API. Expiry is separately correlated to the CAS receipt.
    return hashlib.sha256(json.dumps(
        [grant["subscription_uuid"], grant["credential_uuid"], grant.get("credentials", [])],
        sort_keys=True, separators=(",", ":"),
    ).encode()).hexdigest()


class _SQLGrantCandidates:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def bound_group(self, node_uuid: str, generation: int):
        return await self.db.scalar(select(node_agent_blazecore_groups.c.group_id).where(
            node_agent_blazecore_groups.c.node_uuid == node_uuid,
            node_agent_blazecore_groups.c.generation == generation,
        ))

    async def eligible(self, group_id: int, now: datetime, limit: int):
        rows = (await self.db.execute(
            select(Subscription.uuid, Subscription.proxy_settings, Subscription._expire)
            .select_from(Subscription)
            .join(subscriptions_groups_association,
                  subscriptions_groups_association.c.subscription_uuid == Subscription.uuid)
            .join(Group, Group.id == subscriptions_groups_association.c.groups_id)
            .outerjoin(Admin, Admin.id == Subscription.admin_id)
            .outerjoin(AdminRole, AdminRole.id == Admin.role_id)
            .where(Group.id == group_id, Group.is_disabled.is_(False))
            .where(*subscription_admission_predicates(now))
            .order_by(Subscription.uuid).limit(limit)
        )).all()
        return [grant_policy.GrantCandidate(*row) for row in rows]


async def build_blaze_grants(db: AsyncSession, node_uuid: str, generation: int, now: datetime,
                             *, protocols: set[str] | None = None) -> list[dict]:
    return await build_grants(_SQLGrantCandidates(db), node_uuid, generation, now, protocols)



async def build_checked_blaze_grants(db: AsyncSession, node_uuid: str, generation: int, now: datetime,
                                     *, protocols: set[str] | None = None) -> BoundGrantProjection:
    return await build_checked_grants(_SQLGrantCandidates(db), node_uuid, generation, now, protocols)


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
    new = _new_grant_rows(node_uuid, generation, epoch, grants, now, existing)
    if len(existing) + len(new) > MAX_EPOCH_SUBJECTS:
        return False
    if new:
        await db.execute(insert(table), new)
    if access_revision is None:
        return True
    if int(access_revision) == MAX_UINT64:
        return False
    await _record_grant_intent(db, node_uuid, generation, epoch, grants, access_revision, profile_revision, sync_id)
    return True


def _new_grant_rows(node_uuid, generation, epoch, grants, now, existing):
    return [
        {"node_uuid": node_uuid, "epoch": str(epoch), "subscription_uuid": UUID(g["subscription_uuid"]),
         "generation": generation, "uplink": "0", "downlink": "0", "issued_at": now}
        for g in grants if UUID(g["subscription_uuid"]) not in existing
    ]


async def _record_grant_intent(db, node_uuid, generation, epoch, grants, access_revision, profile_revision, sync_id):
    """Only matching native receipts confirm a lease after intent delivery."""
    table = node_agent_blazecore_usage
    for g in grants:
        await db.execute(update(table).where(
            table.c.node_uuid == node_uuid, table.c.epoch == str(epoch),
            table.c.subscription_uuid == UUID(g["subscription_uuid"]),
            table.c.generation == generation,
        ).values(issued_expiry=g["expires_at"], issued_revision=str(int(access_revision) + 1),
                 issued_profile_revision=int(profile_revision) if profile_revision else None,
                 issued_sync_id=sync_id, issued_credential_digest=blaze_credential_digest(g)))


async def invalidate_blaze_billing(db: AsyncSession, node_uuid: str) -> None:
    """Explicit group/profile/lifecycle transitions reset the billing baseline."""
    table = node_agent_blazecore_usage
    await db.execute(update(table).where(
        table.c.node_uuid == node_uuid, table.c.billing_ready.is_(True),
    ).values(billing_ready=False))


def lease_evidence(previous: dict, report: BlazeAccessReport, sample: BlazeAccessSample, now: datetime) -> dict:
    receipt = Observation(report.revision, str(report.applied_sync_id) if report.applied_sync_id is not None else None,
                          sample.expires_at)
    return observed_lease(previous, receipt, now)


async def charge_blaze_delta(db: AsyncSession, subscription_uuid: UUID, charge: int, now: datetime) -> tuple[bool, int | None]:
    """Atomic technical quota accounting, preserving the Xray lock order."""
    if charge <= 0 or charge > MAX_TOTAL_BYTES:
        raise BlazeAccountingError("BlazeCore counter exceeds accounting bounds")
    used, limit, admin_id = (await db.execute(select(
        Subscription.used_traffic, Subscription.data_limit, Subscription.admin_id,
    ).where(Subscription.uuid == subscription_uuid))).one()
    result = await db.execute(update(Subscription).where(
        Subscription.uuid == subscription_uuid,
        Subscription.used_traffic <= MAX_TOTAL_BYTES - charge,
    ).values(used_traffic=Subscription.used_traffic + charge, online_at=func.greatest(Subscription.online_at, now)))
    if result.rowcount != 1:
        raise BlazeAccountingError("BlazeCore subscription counter overflow")
    if admin_id is not None:
        result = await db.execute(update(Admin).where(
            Admin.id == admin_id, Admin.used_traffic <= MAX_TOTAL_BYTES - charge,
        ).values(used_traffic=Admin.used_traffic + charge))
        if result.rowcount != 1:
            raise BlazeAccountingError("BlazeCore administrator counter overflow")
    return bool(limit and limit > 0 and used < limit <= used + charge), admin_id


class SqlUsageStore:
    def __init__(self, db: AsyncSession, node: str, generation: int, epoch: str, *, observation: dict | None = None,
                 peer_samples=None, on_usage=None, verify_scopes=None) -> None:
        self.verify_scopes = verify_scopes
        self.on_usage = on_usage
        self.traffic_owners: set[int | None] = set()
        self.up = self.down = 0
        self.peer_samples = peer_samples
        self.observation = observation
        self.db = db
        self.node = node
        self.generation = generation
        self.epoch = epoch

    async def lock_report(self, subjects: tuple[UUID, ...]) -> bool:
        # Match Xray lock order: subscriptions, Node, desired state, cursors.
        owners = set(subjects) | {s.binding.subject for s in self.peer_samples or ()}
        await self.db.execute(select(Subscription.uuid).where(
            Subscription.uuid.in_(owners)
        ).order_by(Subscription.uuid).with_for_update())
        running = await lock_running_blaze(self.db, self.node, self.generation)
        if running and self.observation:
            return await self._observe_session()
        return running is not None

    async def account_peers(self, now):
        if self.observation and self.peer_samples is not None:
            await apply_peer_usage(self, now)

    async def verified_scopes(self, report, now):
        return await self.verify_scopes(self.db, self.generation, report, now) if self.verify_scopes else []

    async def account_scopes(self, verified, now):
        await apply_scoped_usage(self, verified, now)

    async def _observe_session(self) -> bool:
        node = node_agent_registrations
        result = await self.db.execute(update(node).where(
            node.c.node_uuid == self.node,
            node.c.peer_observation["session"].as_string() == self.observation["session"],
        ).values(peer_observation=self.observation))
        if result.rowcount and self.observation.get("document_revision") and self.observation["runtime_generation"] == "1":
            await self._rebind_document()
        return result.rowcount == 1

    async def _rebind_document(self) -> None:
        # Node verifies the persisted document against the applied journal
        # on a fresh process. This never acknowledges a pending assignment.
        profile = node_agent_blazecore_profiles
        revision = int(self.observation["document_revision"])
        await self.db.execute(update(profile).where(
            profile.c.node_uuid == self.node, profile.c.generation == self.generation,
            profile.c.status == "applied", profile.c.revision == revision,
            profile.c.applied_revision == revision, profile.c.epoch != self.epoch,
            profile.c.source_config_id.is_not(None),
        ).values(epoch=self.epoch, native_generation="1"))

    async def lock_cursors(self):
        table = node_agent_blazecore_usage
        rows = (await self.db.execute(select(table).where(
            table.c.node_uuid == self.node, table.c.epoch == self.epoch, table.c.generation == self.generation,
        ).with_for_update())).mappings()
        return {r["subscription_uuid"]: r for r in rows}

    async def eligible_profile(self, runtime_generation: str, now: datetime):
        p = node_agent_blazecore_profiles
        profile = (await self.db.execute(select(p).where(
            p.c.node_uuid == self.node, p.c.generation == self.generation,
            p.c.status == "applied", p.c.revision == p.c.applied_revision,
            p.c.epoch == self.epoch, p.c.native_generation == runtime_generation,
        ))).mappings().one_or_none()
        if not profile:
            return None, {}
        # Native XHTTP-only profiles have no direct TLS ports; grants still
        # carry an authenticated lease and the same credential digest as WSS.
        grants = await build_blaze_grants(self.db, self.node, self.generation, now, protocols=set(profile["ports"]))
        return profile["revision"], {UUID(g["subscription_uuid"]): blaze_credential_digest(g) for g in grants}

    async def charge(self, subscription: UUID, amount: int, now: datetime) -> bool:
        crossed, owner = await charge_blaze_delta(self.db, subscription, amount, now)
        self.traffic_owners.add(owner)
        return crossed

    async def record(self, sample: UsageSample, decision: SampleDecision, now: datetime) -> None:
        table = node_agent_blazecore_usage
        if decision.charge:
            previous = (await self.db.execute(select(table.c.uplink, table.c.downlink).where(
                table.c.node_uuid == self.node, table.c.epoch == self.epoch,
                table.c.subscription_uuid == sample.subscription,
            ))).one()
            await self.record_proxy_hour(
                sample.subscription, now, int(sample.uplink) - int(previous.uplink), int(sample.downlink) - int(previous.downlink),
            )
        await self.db.execute(update(table).where(
            table.c.node_uuid == self.node, table.c.epoch == self.epoch,
            table.c.subscription_uuid == sample.subscription,
        ).values(uplink=sample.uplink, downlink=sample.downlink, observed_at=now,
                 billing_ready=decision.eligible, **decision.lease))

    async def record_peer_hours(self, config_id, now, deltas):
        table = node_agent_blazecore_peer_hours
        bucket = now.replace(minute=0, second=0, microsecond=0)
        scope = table.c.node_uuid == self.node, table.c.bucket_start == bucket
        query = select(table).where(*scope, table.c.peer_id.in_([peer for peer, _ in deltas]))
        previous = {r.peer_id: r for r in await self.db.execute(query)}
        fresh, changed = [], []
        for (peer, binding), (up, down) in deltas.items():
            _check_increment(previous.get(peer), up, down)
            self.up += up
            self.down += down
            if peer in previous:
                changed.append({"peer": peer, "up": up, "down": down})
            else:
                fresh.append({"node_uuid": self.node, "bucket_start": bucket, "peer_id": peer, "config_id": config_id,
                              "subscription_uuid": binding.subject, "inbound_tag": binding.inbound, "device_id": binding.device,
                              "uplink": up, "downlink": down})
        await _write_peer_hours(self.db, scope, fresh, changed)

    async def record_proxy_hour(self, subject, now, up, down):
        key = {"node_uuid": self.node, "subscription_uuid": subject, "bucket_start": now.replace(minute=0, second=0, microsecond=0)}
        await _increment(self.db, node_agent_blazecore_usage_hours, key, up, down)
        self.up += up
        self.down += down

    async def request_reconcile(self) -> None:
        await mark_reconcile_intent(self.db)

    async def commit(self) -> None:
        if self.up or self.down:
            await _increment(self.db, node_agent_blazecore_totals, {"node_uuid": self.node}, self.up, self.down)
        await self.db.commit()
        await traffic_committed(self.traffic_owners)
        if self.on_usage and (self.up or self.down):
            await self.on_usage(self.node)


async def _write_peer_hours(db, scope, fresh, changed):
    table = node_agent_blazecore_peer_hours
    if fresh:
        await db.execute(insert(table), fresh)
    if changed:
        stmt = update(table).where(*scope, table.c.peer_id == bindparam("peer")).values(
            uplink=table.c.uplink + bindparam("up"), downlink=table.c.downlink + bindparam("down"),
        )
        await db.execute(stmt, changed)


def _check_increment(previous, up, down):
    if previous is not None:
        up += previous.uplink
        down += previous.downlink
    if max(up, down) > MAX_TOTAL_BYTES:
        raise BlazeAccountingError("BlazeCore traffic counter overflow")


async def _increment(db, table, key, up, down):
    # Caller holds the registration row lock for this Node.
    match = tuple(table.c[k] == v for k, v in key.items())
    prev = (await db.execute(select(table).where(*match))).one_or_none()
    _check_increment(prev, up, down)
    if prev is None:
        await db.execute(insert(table).values(**key, uplink=up, downlink=down))
        return
    await db.execute(update(table).where(*match).values(uplink=prev.uplink + up, downlink=prev.downlink + down))


async def apply_scoped_usage(store, verified, now):
    if not verified:
        return
    cursors = node_agent_blazecore_scope_cursors
    rows = (await store.db.execute(select(cursors).where(cursors.c.node_uuid == store.node))).mappings()
    previous = {(row["tag"], row["subscription_uuid"]): row for row in rows}
    totals = {}
    for tag, subject, revision, digest, up, down, expires in verified:
        key = {"node_uuid": store.node, "tag": tag, "subscription_uuid": subject}
        state = {"generation": store.generation, "epoch": store.epoch, "profile_revision": revision, "credential_digest": digest}
        delta = await advance_cursor(store.db, previous.get((tag, subject)), key, state, up, down, expires, now)
        if delta:
            sent, received = totals.get(subject, (0, 0))
            totals[subject] = sent + delta[0], received + delta[1]
    for subject, (up, down) in totals.items():
        if await store.charge(subject, up + down, now):
            await store.request_reconcile()
        await store.record_proxy_hour(subject, now, up, down)


async def advance_cursor(db, previous, key, state, up, down, expires, now):
    table = node_agent_blazecore_scope_cursors
    values = {**state, "uplink": up, "downlink": down, "expires": expires}
    if previous is None:
        await db.execute(insert(table).values(**key, **values))
        return None
    same = all(previous[k] == v for k, v in state.items())
    delta = int(up) - int(previous["uplink"]), int(down) - int(previous["downlink"])
    if same and min(delta) < 0:
        return None
    if same and not sum(delta) and previous["expires"] == expires:
        return None
    await db.execute(update(table).where(*(table.c[k] == v for k, v in key.items())).values(**values))
    if same and previous["expires"] > now.timestamp() and sum(delta):
        return delta
    return None


async def record_blaze_report(db: AsyncSession, node_uuid: str, generation: int, report: BlazeAccessReport,
                              *, session: str | None = None, verify_scopes=None, peer_samples=None, on_usage=None, site_devices=None) -> bool:
    sync_id = str(report.applied_sync_id) if report.applied_sync_id is not None else None
    snapshot = UsageSnapshot(
        report.revision, sync_id, report.runtime_generation,
        tuple(UsageSample(s.subscription_uuid, s.uplink, s.downlink, s.expires_at) for s in report.subjects),
    )
    observation = None
    if session:
        observation = {"session": session, "epoch": str(report.epoch), "generation": generation,
                       "peer_traffic_ready": report.can_meter_peers, "site_devices": site_devices or {},
                       "document_revision": report.peer_document_revision, "peer_revision": report.peer_profile_revision,
                       "runtime_generation": report.runtime_generation, "at": datetime.now(UTC).timestamp()}
    store = SqlUsageStore(db, node_uuid, generation, str(report.epoch), observation=observation,
                          peer_samples=peer_samples, on_usage=on_usage, verify_scopes=verify_scopes)
    if report.scopes is not None:
        return await reconcile_scopes(store, report, lambda: datetime.now(UTC))
    return await reconcile_usage(store, snapshot, lambda: datetime.now(UTC))
