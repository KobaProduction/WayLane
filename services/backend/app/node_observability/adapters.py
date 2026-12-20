"""SQLAlchemy reader for authenticated node reports. No write-capable port is exposed."""

from sqlalchemy import select

from app.db.crud.settings import read_blazecore_traffic_accounting, read_traffic_accounting
from app.db.models import (
    node_agent_blazecore_usage as blaze,
    node_agent_events as events,
    node_agent_registrations as nodes,
    node_agent_xray_desired as desired,
    node_agent_xray_usage_cursors as cursors,
    node_agent_xray_usage_hours as hours,
)
from app.db.node_machine_metrics import read_machine_metrics
from app.db.xray_assignment_view import xray_assignment_control_fields
from app.node_event_history.adapters import result_metadata


def _event_record(row):
    fields = result_metadata(row["kind"], row["status"], row["operation"], row["error_code"])
    return {**{key: row[key] for key in ("event_uuid", "created_at", "kind", "status", "core_id", "generation")}, **fields}


def _registration_observation(row):
    metrics, received_at = read_machine_metrics(row["machine_metrics"])
    return dict(row, machine_metrics=metrics, machine_metrics_received_at=received_at)


class SQLObservations:
    def __init__(self, db):
        self.db = db

    async def _rows(self, query):
        return (await self.db.execute(query)).mappings().all()

    async def assignments(self, core_id, limit):
        return await self._rows(select(desired.c.node_uuid, desired.c.config, desired.c.generation,
            desired.c.applied_generation, desired.c.runtime_status, desired.c.action, nodes.c.display_name,
            *xray_assignment_control_fields())
            .join(nodes, nodes.c.node_uuid == desired.c.node_uuid).where(desired.c.source_core_id == core_id)
            .order_by(nodes.c.display_name).limit(limit))

    async def node_exists(self, node):
        return await self.db.scalar(select(nodes.c.node_uuid).where(nodes.c.node_uuid == node)) is not None

    async def events(self, node, limit):
        rows = await self._rows(select(events).where(events.c.node_uuid == node)
                                .order_by(events.c.created_at.desc(), events.c.event_uuid.desc()).limit(limit))
        return [_event_record(row) for row in rows]

    async def registrations(self, limit):
        rows = await self._rows(select(nodes.c.node_uuid, nodes.c.display_name, nodes.c.status,
            nodes.c.last_seen_at, nodes.c.machine_metrics).order_by(nodes.c.display_name).limit(limit))
        return [_registration_observation(row) for row in rows]

    async def counters(self, limit, identities: set[str] | None = None):
        query = select(cursors.c.node_uuid, cursors.c.total_uplink, cursors.c.total_downlink)
        if identities is not None:
            query = query.where(cursors.c.node_uuid.in_(identities))
        return await self._rows(query.limit(limit))

    async def hours(self, since, node, subscription, limit):
        query = select(hours.c.node_uuid, hours.c.subscription_uuid, hours.c.bucket_start, hours.c.uplink,
                       hours.c.downlink).where(hours.c.bucket_start >= since)
        if node is not None:
            query = query.where(hours.c.node_uuid == node)
        if subscription is not None:
            query = query.where(hours.c.subscription_uuid == subscription)
        return await self._rows(query.order_by(hours.c.bucket_start.desc()).limit(limit))

    async def node_counters(self, node, limit):
        return await self._rows(select(cursors.c.subscription_uuid, cursors.c.total_uplink, cursors.c.total_downlink,
            cursors.c.epoch_started_at, cursors.c.observed_at).where(cursors.c.node_uuid == node)
            .order_by(cursors.c.subscription_uuid).limit(limit))

    async def blaze_usage(self, node, limit, offset):
        return await self._rows(select(blaze.c.node_uuid, blaze.c.epoch, blaze.c.subscription_uuid,
            blaze.c.generation, blaze.c.uplink, blaze.c.downlink, blaze.c.observed_at, blaze.c.lease_expires_at)
            .where(blaze.c.node_uuid == node, blaze.c.observed_at.is_not(None))
            .order_by(blaze.c.epoch, blaze.c.subscription_uuid).limit(limit).offset(offset))

    async def xray_billing_enabled(self):
        return (await read_traffic_accounting(self.db)).enabled

    async def blaze_billing_enabled(self):
        return (await read_blazecore_traffic_accounting(self.db)).enabled
