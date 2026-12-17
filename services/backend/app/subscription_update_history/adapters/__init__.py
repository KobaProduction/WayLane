import asyncio
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager

from sqlalchemy import delete, func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Subscription, SubscriptionUpdate

from ..application import BufferAdmission, PendingUpdates
from ..domain import FieldBounds, SubscriptionUpdateRecord


def storage_field_bounds() -> FieldBounds:
    columns = SubscriptionUpdate.__table__.columns
    return FieldBounds(columns.user_agent.type.length or 512, columns.ip.type.length or 64, columns.hwid.type.length or 256)


class LockedUpdateBuffer:
    def __init__(self) -> None:
        self._pending = PendingUpdates()
        self._lock = asyncio.Lock()
        self._drain_lock = asyncio.Lock()

    def pending_count(self) -> int:
        return len(self._pending.records)

    async def clear(self) -> None:
        async with self._lock:
            self._pending.records.clear()

    def serialize_drain(self) -> AbstractAsyncContextManager[None]:
        return self._drain_lock

    async def admit(self, record: SubscriptionUpdateRecord, *, threshold: int, capacity: int) -> BufferAdmission:
        async with self._lock:
            return self._pending.admit(record, threshold=threshold, capacity=capacity)

    async def take(self, batch_size: int) -> list[SubscriptionUpdateRecord]:
        async with self._lock:
            return self._pending.take(batch_size)

    async def restore(self, batch: list[SubscriptionUpdateRecord], *, capacity: int) -> None:
        async with self._lock:
            self._pending.restore(batch, capacity=capacity)


def _values(record: SubscriptionUpdateRecord) -> dict:
    return {
        "subscription_uuid": record.subscription_uuid,
        "user_agent": record.user_agent,
        "ip": record.ip,
        "hwid": record.hwid,
        "created_at": record.created_at,
    }


class SqlSubscriptionHistory:
    def __init__(self, sessions: Callable[[], AbstractAsyncContextManager[AsyncSession]]):
        self.sessions = sessions

    async def write_surviving(self, batch: list[SubscriptionUpdateRecord]) -> int:
        async with self.sessions() as db:
            # Lock surviving parents until commit so deletes cannot invalidate the foreign keys.
            subscription_uuids = sorted({record.subscription_uuid for record in batch})
            existing = set(await db.scalars(
                select(Subscription.uuid)
                .where(Subscription.uuid.in_(subscription_uuids))
                .order_by(Subscription.uuid)
                .with_for_update(read=True, key_share=True)
            ))
            live = [_values(record) for record in batch if record.subscription_uuid in existing]
            if live:
                await db.execute(insert(SubscriptionUpdate.__table__), live)
            await db.commit()
        return len(live)

    async def prune_beyond(self, limit: int) -> int:
        async with self.sessions() as db:
            # Rank newest records first and delete in a single fixed-size statement. The
            # derived table lets MySQL delete from the same table this subquery reads.
            ranked = select(
                SubscriptionUpdate.id,
                func.row_number()
                .over(
                    partition_by=SubscriptionUpdate.subscription_uuid,
                    order_by=(SubscriptionUpdate.created_at.desc(), SubscriptionUpdate.id.desc()),
                )
                .label("rn"),
            ).subquery()
            excess_ids = select(ranked.c.id).where(ranked.c.rn > limit)
            result = await db.execute(
                delete(SubscriptionUpdate)
                .where(SubscriptionUpdate.id.in_(excess_ids))
                .execution_options(synchronize_session=False)
            )
            await db.commit()
        return result.rowcount
