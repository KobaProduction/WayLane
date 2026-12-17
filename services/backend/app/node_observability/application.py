"""Read-only node analytics use cases; do not convert counters into bandwidth or billing totals."""

from collections.abc import Callable, Mapping
from datetime import datetime, timedelta
from uuid import UUID

from .domain import (
    InvalidScope,
    NodeMissing,
    blaze_observation,
    bounded,
    hour_row,
    public_assignment,
    public_event,
    sample,
    summary_rows,
)
from .ports import Observations

_XRAY_SOURCE = "xray-statsquery/private-wss"


class NodeReports:
    def __init__(self, source: Observations, clock: Callable[[], datetime], *,
                 assignment_available: Callable[[Mapping, datetime], bool]):
        self.source, self.clock = source, clock
        self.assignment_available = assignment_available

    async def assignments(self, core_id: int):
        if core_id < 1:
            raise InvalidScope("Core ID must be positive")
        rows = bounded(await self.source.assignments(core_id, 257), 256, "Too many Nodes assigned to this Core")
        now = self.clock()
        return {"assignments": [public_assignment(row, self.assignment_available(row, now)) for row in rows]}

    async def events(self, node: str, limit: int):
        if not 1 <= limit <= 500:
            raise InvalidScope("Event limit must be between 1 and 500")
        if not await self.source.node_exists(node):
            raise NodeMissing("Node not registered")
        return {"node_uuid": node, "events": [public_event(row) for row in await self.source.events(node, limit)]}

    async def summary(self):
        registrations = bounded(await self.source.registrations(513), 512,
                                "Too many Node registrations for a single summary")
        counters = bounded(await self.source.counters(32_769), 32_768, "Too many Xray cursor records for a single summary")
        rows = summary_rows(registrations, counters, self.clock())
        return {"billing_authoritative": False, "billing_enabled": await self.source.xray_billing_enabled(),
                "traffic_kind": "cumulative_xray_stats_not_bandwidth_speed", "nodes": rows,
                "registered_nodes": len(rows), "fresh_wss_nodes": sum(1 for row in rows if row["wss_fresh"])}

    async def hours(self, node: str | None, subscription: UUID | None, days: int):
        if not 1 <= days <= 90:
            raise InvalidScope("Usage window must be 1-90 days")
        rows = bounded(await self.source.hours(self.clock() - timedelta(days=days), node, subscription, 5_001),
                       5_000, "Too many Xray usage records; narrow the filter")
        return {"billing_authoritative": False, "source": _XRAY_SOURCE, "granularity": "observation_utc_hour",
                "rows": [hour_row(row) for row in rows]}

    async def xray(self, node: str):
        rows = bounded(await self.source.node_counters(node, 1025), 1024,
                       "Too many per-subscription observations for this Node")
        return {"billing_authoritative": False, "billing_enabled": await self.source.xray_billing_enabled(),
                "source": _XRAY_SOURCE, "samples": [sample(row) for row in rows]}

    async def blaze(self, node: str, limit: int, offset: int):
        if not 1 <= limit <= 500 or not 0 <= offset <= 100_000:
            raise InvalidScope("Invalid diagnostic usage page")
        rows = await self.source.blaze_usage(node, limit, offset)
        return {"billing": await self.source.blaze_billing_enabled(), "items": [blaze_observation(row) for row in rows]}
