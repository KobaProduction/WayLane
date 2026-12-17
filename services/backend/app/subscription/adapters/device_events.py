"""Read-only device event projections for the operator dashboard."""

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.subscription_events import subscription_device_events


async def recent_device_events(db: AsyncSession) -> list[dict]:
    events = subscription_device_events.c
    rows = (await db.execute(
        select(events.id, events.event_type, events.status, events.attempts, events.last_error,
               events.created_at, events.delivered_at, events.next_attempt_at)
        .order_by(events.created_at.desc()).limit(100)
    )).mappings()
    return [dict(row) for row in rows]


async def device_event_summary(db: AsyncSession) -> dict:
    status = subscription_device_events.c.status
    rows = (await db.execute(select(status, func.count()).group_by(status))).all()
    return dict(rows)
