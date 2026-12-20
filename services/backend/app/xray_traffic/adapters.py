"""Validate WSS DTOs and persist Xray observations through one SQL transaction."""

import math
from datetime import UTC, datetime, timedelta
from uuid import UUID

from pydantic import UUID4, BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from sqlalchemy import and_, insert, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import subscription_reconcile
from app.db.base import begin_immediate_if_sqlite
from app.db.crud.settings import read_traffic_accounting
from app.db.models import (
    Admin,
    AdminRole,
    AdminStatus,
    Group,
    ProxyInbound,
    Subscription,
    SubscriptionStatus,
    inbounds_groups_association,
    node_agent_registrations,
    node_agent_xray_managed_inbounds,
    node_agent_xray_usage_cursors,
    node_agent_xray_usage_hours,
    subscriptions_groups_association,
)
from app.db.subscription_admission import admitted_entitlement
from app.observability.operations import emit
from app.xray_traffic.application import record_traffic
from app.xray_traffic.domain import MAX_SAMPLE_BYTES, MAX_TOTAL_BYTES, Bytes, Cursor, Sample


class XrayTrafficSample(BaseModel):
    model_config = ConfigDict(extra="forbid")
    subscription_uuid: UUID4
    uplink: int = Field(ge=0, le=MAX_SAMPLE_BYTES)
    downlink: int = Field(ge=0, le=MAX_SAMPLE_BYTES)

    @field_validator("uplink", "downlink", mode="before")
    @classmethod
    def exact_byte_count(cls, value):
        if (isinstance(value, bool) or not isinstance(value, (int, float))
                or isinstance(value, float) and (not math.isfinite(value) or not value.is_integer())):
            raise ValueError("Xray traffic counters must be exact nonnegative integer bytes")
        return value


class XrayTrafficSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")
    epoch: datetime
    samples: list[XrayTrafficSample] = Field(min_length=1, max_length=1024)

    @field_validator("epoch")
    @classmethod
    def real_start_time(cls, value: datetime) -> datetime:
        if (value.tzinfo is None or value.utcoffset() is None
                or value < datetime(2020, 1, 1, tzinfo=UTC)
                or value > datetime.now(UTC) + timedelta(minutes=2)):
            raise ValueError("Xray start epoch must be a past timezone-aware timestamp")
        return value.astimezone(UTC)

    @model_validator(mode="after")
    def unique_subscription_records(self):
        if len({item.subscription_uuid for item in self.samples}) != len(self.samples):
            raise ValueError("Duplicate subscription UUID in the Xray traffic snapshot")
        return self


def _cursor(row) -> Cursor:
    return Cursor(
        row["epoch_started_at"], Bytes(row["uplink"], row["downlink"]),
        Bytes(row["total_uplink"], row["total_downlink"]), bool(row["billing_ready"]),
        Bytes(row["accounted_uplink"], row["accounted_downlink"]),
    )


class SqlTrafficStore:
    def __init__(self, db: AsyncSession, node_uuid: str) -> None:
        self.db = db
        self.node_uuid = node_uuid

    async def lock_reporting_scope(self, subscriptions: tuple[UUID, ...]) -> tuple[bool, bool]:
        billing = await self._lock_billing_and_subscriptions(subscriptions)
        node = (await self.db.execute(
            select(node_agent_registrations.c.status)
            .where(node_agent_registrations.c.node_uuid == self.node_uuid)
            .with_for_update()
        )).scalar_one_or_none()
        if node != "approved":
            raise ValueError("Only approved Nodes may report Xray traffic")
        managed = await self.db.scalar(
            select(node_agent_xray_managed_inbounds.c.node_uuid)
            .where(node_agent_xray_managed_inbounds.c.node_uuid == self.node_uuid)
            .limit(1)
        )
        return billing, bool(managed)

    async def _lock_billing_and_subscriptions(self, subscriptions: tuple[UUID, ...]) -> bool:
        # Keep lock order identical to the commercial API: settings, subscriptions, then Node.
        if self.db.bind is not None and self.db.bind.dialect.name == "sqlite":
            await begin_immediate_if_sqlite(self.db)
        billing = (await read_traffic_accounting(self.db, lock=True)).enabled
        if self.db.bind is not None and self.db.bind.dialect.name != "sqlite":
            await self.db.execute(
                select(Subscription.uuid)
                .where(Subscription.uuid.in_(subscriptions))
                .order_by(Subscription.uuid)
                .with_for_update()
            )
        return billing

    async def known_subscriptions(self, subscriptions: tuple[UUID, ...]) -> set[UUID]:
        return set((await self.db.execute(
            select(Subscription.uuid).where(Subscription.uuid.in_(subscriptions))
        )).scalars())

    async def lock_cursors(self, subscriptions: tuple[UUID, ...]) -> dict[UUID, Cursor]:
        rows = await self.db.execute(
            select(node_agent_xray_usage_cursors)
            .where(
                node_agent_xray_usage_cursors.c.node_uuid == self.node_uuid,
                node_agent_xray_usage_cursors.c.subscription_uuid.in_(subscriptions),
            ).with_for_update()
        )
        return {row["subscription_uuid"]: _cursor(row) for row in rows.mappings()}

    async def billing_subscriptions(self, subscriptions: tuple[UUID, ...], now: datetime) -> set[UUID]:
        query = self._in_scope_subscriptions().where(
            Subscription.uuid.in_(subscriptions), Group.is_disabled.is_(False),
            admitted_entitlement(),
            Subscription.status.in_([SubscriptionStatus.active, SubscriptionStatus.on_hold]),
            self._admin_allows_access(),
            (Subscription._expire.is_(None)) | (Subscription._expire > now),
        ).distinct()
        return set((await self.db.execute(query)).scalars())

    def _in_scope_subscriptions(self):
        return (
            select(Subscription.uuid)
            .join(subscriptions_groups_association,
                  subscriptions_groups_association.c.subscription_uuid == Subscription.uuid)
            .join(Group, Group.id == subscriptions_groups_association.c.groups_id)
            .join(inbounds_groups_association, inbounds_groups_association.c.group_id == Group.id)
            .join(ProxyInbound, ProxyInbound.id == inbounds_groups_association.c.inbound_id)
            .join(node_agent_xray_managed_inbounds,
                  node_agent_xray_managed_inbounds.c.inbound_tag == ProxyInbound.tag)
            .outerjoin(Admin, Admin.id == Subscription.admin_id)
            .outerjoin(AdminRole, AdminRole.id == Admin.role_id)
            .where(node_agent_xray_managed_inbounds.c.node_uuid == self.node_uuid)
        )

    @staticmethod
    def _admin_allows_access():
        return or_(
            Admin.id.is_(None),
            Admin.status == AdminStatus.active,
            and_(Admin.status == AdminStatus.limited, AdminRole.disconnect_users_when_limited.is_(False)),
            and_(Admin.status == AdminStatus.disabled, AdminRole.disconnect_users_when_disabled.is_(False)),
        )

    async def charge_usage(self, subscription: UUID, charge: int, now: datetime) -> tuple[int, int | None]:
        old_used, limit, admin_id = (await self.db.execute(
            select(Subscription.used_traffic, Subscription.data_limit, Subscription.admin_id)
            .where(Subscription.uuid == subscription)
        )).one()
        result = await self.db.execute(
            update(Subscription)
            .where(Subscription.uuid == subscription, Subscription.used_traffic <= MAX_TOTAL_BYTES - charge)
            .values(used_traffic=Subscription.used_traffic + charge, online_at=now)
        )
        if result.rowcount != 1:
            raise ValueError("Xray commercial counter overflow or missing subscription")
        if admin_id is not None:
            await self._charge_admin(admin_id, charge)
        return old_used, limit

    async def _charge_admin(self, admin_id: int, charge: int) -> None:
        result = await self.db.execute(
            update(Admin)
            .where(Admin.id == admin_id, Admin.used_traffic <= MAX_TOTAL_BYTES - charge)
            .values(used_traffic=Admin.used_traffic + charge)
        )
        if result.rowcount != 1:
            raise ValueError("Xray commercial admin counter overflow or missing administrator")

    async def add_hourly_usage(self, subscription: UUID, observed: Bytes, now: datetime) -> None:
        table = node_agent_xray_usage_hours
        hour = now.replace(minute=0, second=0, microsecond=0)
        scope = (table.c.node_uuid == self.node_uuid, table.c.subscription_uuid == subscription,
                 table.c.bucket_start == hour)
        hourly = (await self.db.execute(select(table).where(*scope).with_for_update())).mappings().one_or_none()
        if hourly is None:
            await self.db.execute(insert(table).values(
                node_uuid=self.node_uuid, subscription_uuid=subscription, bucket_start=hour,
                uplink=observed.uplink, downlink=observed.downlink,
            ))
            return
        if (Bytes(hourly["uplink"], hourly["downlink"]) + observed).exceeds_storage_limit():
            raise ValueError("Hourly Xray usage exceeds bigint bounds")
        await self.db.execute(update(table).where(*scope).values(
            uplink=table.c.uplink + observed.uplink, downlink=table.c.downlink + observed.downlink,
        ))

    async def write_cursor(self, subscription: UUID, cursor: Cursor, now: datetime, existing: bool) -> None:
        table = node_agent_xray_usage_cursors
        values = {
            "epoch_started_at": cursor.epoch, "uplink": cursor.counters.uplink,
            "downlink": cursor.counters.downlink, "total_uplink": cursor.totals.uplink,
            "total_downlink": cursor.totals.downlink, "billing_ready": cursor.billing_ready,
            "accounted_uplink": cursor.accounted.uplink, "accounted_downlink": cursor.accounted.downlink,
            "observed_at": now,
        }
        if existing:
            await self.db.execute(update(table).where(
                table.c.node_uuid == self.node_uuid, table.c.subscription_uuid == subscription,
            ).values(**values))
        else:
            await self.db.execute(insert(table).values(
                node_uuid=self.node_uuid, subscription_uuid=subscription, **values,
            ))

    async def request_reconcile(self) -> None:
        await subscription_reconcile.mark_reconcile_intent(self.db)

    async def commit(self) -> None:
        await self.db.commit()


async def record_xray_traffic(db: AsyncSession, node_uuid: str, snapshot: XrayTrafficSnapshot) -> dict:
    samples = tuple(Sample(item.subscription_uuid, Bytes(item.uplink, item.downlink)) for item in snapshot.samples)
    report = await record_traffic(SqlTrafficStore(db, node_uuid), snapshot.epoch, samples, lambda: datetime.now(UTC))
    emit("node.xray.usage", node_uuid=node_uuid, updated=report.updated, ignored=report.ignored,
         billing=report.billing, billed_bytes=report.billed,
         observed_uplink_bytes=report.observed.uplink, observed_downlink_bytes=report.observed.downlink)
    result = {"updated": report.updated, "ignored": report.ignored, "billing": report.billing}
    if report.managed:
        result["billed_bytes"] = report.billed
    return result

async def record_usage_payload(db: AsyncSession, node_uuid: str, payload: dict) -> None:
    try:
        snapshot = XrayTrafficSnapshot.model_validate(payload)
    except ValidationError as exc:
        raise ValueError("invalid Xray traffic observation") from exc
    await record_xray_traffic(db, node_uuid, snapshot)
