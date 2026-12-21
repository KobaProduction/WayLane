from datetime import UTC, datetime, timedelta
from typing import Literal, cast
from uuid import UUID

from sqlalchemy import bindparam, delete, func, insert, select, update
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.schema import Table

from app.db.crud.device_tunnels import TunnelRequest
from app.db.crud.wireguard import DevicePoolExhausted, lock_device_pools, release_device_leases
from app.db.models import Subscription, SubscriptionHWID
from app.db.subscription_events import subscription_device_events
from app.subscription.application.device_registration import register_device
from app.subscription.application.device_removal import remove_device, reset_devices
from app.subscription.domain.device_admission import DeviceAdmissionDenied, KnownDevice, PresentedDevice


async def get_subscription_hwids(db: AsyncSession, subscription_uuid: UUID) -> list[SubscriptionHWID]:
    """Retrieve all HWIDs registered for a specific user."""
    stmt = (
        select(SubscriptionHWID)
        .where(SubscriptionHWID.subscription_uuid == subscription_uuid)
        .order_by(SubscriptionHWID.created_at.desc())
    )
    result = await db.execute(stmt)
    return list(result.scalars().all())


async def get_subscription_hwid_by_value(db: AsyncSession, subscription_uuid: UUID, hwid_str: str) -> SubscriptionHWID | None:
    """Retrieve a specific HWID for a user by its value."""
    stmt = select(SubscriptionHWID).where(
        SubscriptionHWID.subscription_uuid == subscription_uuid, SubscriptionHWID.hwid == hwid_str
    )
    return (await db.execute(stmt)).scalar_one_or_none()


async def get_subscription_hwid_count(db: AsyncSession, subscription_uuid: UUID) -> int:
    """Count the number of HWIDs registered for a user."""
    stmt = select(func.count(SubscriptionHWID.id)).where(SubscriptionHWID.subscription_uuid == subscription_uuid)
    return (await db.execute(stmt)).scalar_one()


async def register_subscription_hwid(
    db: AsyncSession,
    subscription_uuid: UUID,
    hwid: str,
    device_os: str | None = None,
    os_version: str | None = None,
    device_model: str | None = None,
    *,
    limit: int | None = None,
    tunnel: TunnelRequest | None = None,
) -> bool:
    """Commit a scoped device registration or report that the cap was reached."""
    port = _SqlRegistration(db, subscription_uuid, tunnel)
    try:
        return await register_device(port, hwid, PresentedDevice(hwid, device_os, os_version, device_model), limit=limit)
    except (DeviceAdmissionDenied, DevicePoolExhausted):
        await db.rollback()
        raise


class _SqlRegistration:
    def __init__(self, db: AsyncSession, subscription_uuid: UUID, tunnel: TunnelRequest | None = None) -> None:
        self.tunnel = tunnel
        self.db, self.uuid = db, subscription_uuid
        self.dialect = db.bind.dialect.name

    async def begin(self, *, limited: bool) -> None:
        # Release an earlier request snapshot before the writer lock/authoritative count.
        if limited or self.dialect == "sqlite":
            await self.db.commit()
        if self.tunnel:
            await self.tunnel.lock(self.db)
        await _lock_subscription(self.db, self.uuid)

    async def lock_device(self, hwid: str) -> SubscriptionHWID | None:
        # A current locking read also serializes first-registration detection on MySQL REPEATABLE READ.
        stmt = (
            select(SubscriptionHWID)
            .where(SubscriptionHWID.subscription_uuid == self.uuid, SubscriptionHWID.hwid == hwid)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none()

    async def count(self) -> int:
        return await get_subscription_hwid_count(self.db, self.uuid)

    async def record_limit(self, limit: int) -> str | None:
        from app.device_webhook_delivery.adapters.runtime import enqueue_device_event

        # The parent lock covers both the cap and the five-minute privacy-safe event throttle.
        events = subscription_device_events.c
        recent = await self.db.scalar(select(events.id).where(
            events.subscription_uuid == self.uuid, events.event_type == "device.limit_reached",
            events.created_at >= datetime.now(UTC) - timedelta(minutes=5),
        ).limit(1))
        if recent is not None:
            return None
        return await enqueue_device_event(self.db, "device.limit_reached", self.uuid, None, {"limit": limit})

    async def register(self, hwid: str, presented: PresentedDevice, existing: KnownDevice | None) -> str | None:
        metadata = _device_metadata(presented)
        now = datetime.now(UTC)
        params = {"subscription_uuid": self.uuid, "hwid": hwid, **metadata, "created_at": now, "last_used_at": now}
        changes = _changed_device_metadata(existing, metadata)
        table = cast(Table, SubscriptionHWID.__table__)
        await self._write_device(table, params)
        if self.tunnel:
            await self.tunnel.allocate(self.db, self.uuid, hwid)
        if changes:
            await self.db.execute(update(table).where(table.c.subscription_uuid == self.uuid, table.c.hwid == hwid).values(**changes))
        if existing is None or changes:
            from app.device_webhook_delivery.adapters.runtime import enqueue_device_event

            event = "device.added" if existing is None else "device.updated"
            return await enqueue_device_event(self.db, event, self.uuid, hwid, metadata)
        return None

    async def _write_device(self, table: Table, params: dict) -> None:
        values = {key: bindparam(key) for key in params}
        if self.dialect == "postgresql":
            stmt = pg_insert(table).values(**values).on_conflict_do_update(
                index_elements=["subscription_uuid", "hwid"], set_={"last_used_at": bindparam("last_used_at")},
            )
            await self.db.execute(stmt, [params])
        elif self.dialect == "mysql":
            stmt = mysql_insert(table).values(**values)
            await self.db.execute(stmt.on_duplicate_key_update(last_used_at=stmt.inserted.last_used_at), [params])
        else:
            await self.db.execute(insert(table).values(**values).prefix_with("OR IGNORE"), [params])
            stmt, refresh = _sqlite_device_refresh(table, params)
            await self.db.execute(stmt, [refresh])

    async def commit(self) -> None:
        await self.db.commit()

    @staticmethod
    def dispatch(event_id: str) -> None:
        from app.device_webhook_delivery.adapters.runtime import dispatch_after_commit

        dispatch_after_commit(event_id)


def _device_metadata(presented: PresentedDevice) -> dict:
    return {
        "device_os": presented.os[:256] if presented.os else None,
        "os_version": presented.version[:128] if presented.version else None,
        "device_model": presented.model[:256] if presented.model else None,
    }


def _changed_device_metadata(existing: KnownDevice | None, metadata: dict) -> dict:
    if existing is None:
        return {}
    return {field: value for field, value in metadata.items() if value is not None and getattr(existing, field) != value}


def _sqlite_device_refresh(table: Table, params: dict):
    stmt = (
        update(table).values(last_used_at=bindparam("last_used_at"))
        .where(table.c.subscription_uuid == bindparam("b_subscription_uuid"), table.c.hwid == bindparam("b_hwid"))
    )
    refresh = {"last_used_at": params["last_used_at"], "b_subscription_uuid": params["subscription_uuid"], "b_hwid": params["hwid"]}
    return stmt, refresh


async def _lock_subscription(db: AsyncSession, uuid: UUID) -> None:
    if db.bind.dialect.name == "sqlite":
        users = cast(Table, Subscription.__table__)
        await db.execute(update(users).where(users.c.uuid == uuid).values(hwid_limit=users.c.hwid_limit))
    else:
        await db.execute(select(Subscription.uuid).where(Subscription.uuid == uuid).with_for_update())


class _SqlDeviceRemoval:
    def __init__(self, db: AsyncSession, subscription_uuid: UUID):
        self.db, self.uuid = db, subscription_uuid

    async def _release(self, hwid: str | None = None) -> None:
        await lock_device_pools(self.db, self.uuid)
        await _lock_subscription(self.db, self.uuid)
        await release_device_leases(self.db, [self.uuid], hwid)

    async def delete_one(self, hwid: str) -> int:
        await self._release(hwid)
        stmt = delete(SubscriptionHWID).where(
            SubscriptionHWID.subscription_uuid == self.uuid, SubscriptionHWID.hwid == hwid,
        )
        return (await self.db.execute(stmt)).rowcount

    async def delete_all(self) -> int:
        await self._release()
        stmt = delete(SubscriptionHWID).where(SubscriptionHWID.subscription_uuid == self.uuid)
        return (await self.db.execute(stmt)).rowcount

    async def enqueue(
        self, event: Literal["device.removed", "device.reset"], hwid: str | None,
        details: dict[str, int] | None = None,
    ) -> str | None:
        from app.device_webhook_delivery.adapters.runtime import enqueue_device_event

        if details is None:
            return await enqueue_device_event(self.db, event, self.uuid, hwid)
        return await enqueue_device_event(self.db, event, self.uuid, hwid, details)

    async def commit(self) -> None:
        await self.db.commit()

    def dispatch(self, event_id: str) -> None:
        from app.device_webhook_delivery.adapters.runtime import dispatch_after_commit

        dispatch_after_commit(event_id)


async def delete_subscription_hwid(db: AsyncSession, subscription_uuid: UUID, hwid: str) -> bool:
    """Delete a specific HWID for a user by its value. Returns True if deleted."""
    return await remove_device(_SqlDeviceRemoval(db, subscription_uuid), hwid)


async def reset_subscription_hwids(db: AsyncSession, subscription_uuid: UUID) -> int:
    """Delete all HWIDs for a user. Returns the number of HWIDs deleted."""
    return await reset_devices(_SqlDeviceRemoval(db, subscription_uuid))
