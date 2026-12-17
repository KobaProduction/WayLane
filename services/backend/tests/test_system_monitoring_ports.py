from datetime import UTC, datetime, timedelta, timezone

import pytest

from app.system_monitoring.application import (
    GlobalBandwidthMissingError,
    MetricsAdminNotFoundError,
    read_subscription_metrics,
    read_worker_health,
)
from app.system_monitoring.domain import (
    Bandwidth,
    MetricsSubject,
    MetricsViewer,
    NodeHeartbeat,
    SubscriptionCounts,
    WorkerStatus,
)

_NOW = datetime(2026, 12, 17, 12, tzinfo=UTC)
_OWN = MetricsSubject(7, 37)
_NAMED = MetricsSubject(9, 55)
_GLOBAL = Bandwidth(111, 222)
_COUNTS = SubscriptionCounts(28, 1, 2, 3, 5, 7, 11)


class MetricsReader:
    def __init__(self):
        self.events = []
        self.admin = _NAMED
        self.global_bandwidth = _GLOBAL

    async def find_admin(self, username):
        self.events.append(("named", username))
        return self.admin

    async def read_global_bandwidth(self):
        self.events.append("global")
        return self.global_bandwidth

    async def count_subscriptions(self, admin_id, online_window):
        self.events.append(("counts", admin_id, online_window))
        return _COUNTS


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("owner", "admin_read", "global_read", "username", "subject", "initial_events"),
    [
        (True, False, False, None, None, ["global"]),
        (True, False, False, "", None, ["global"]),
        (True, False, False, "peer", _NAMED, [("named", "peer")]),
        (False, True, False, "peer", _NAMED, [("named", "peer")]),
        (False, False, True, "peer", _OWN, []),
        (False, False, True, None, None, ["global"]),
        (False, True, False, None, _OWN, []),
        (False, False, False, "", _OWN, []),
    ],
)
async def test_subscription_scope_preserves_read_order(
    owner, admin_read, global_read, username, subject, initial_events
):
    viewer = MetricsViewer(_OWN, owner, admin_read, global_read)
    reader = MetricsReader()
    got = await read_subscription_metrics(reader, viewer, username)
    assert got.counts == _COUNTS
    assert got.bandwidth == (Bandwidth(0, subject.used_traffic) if subject else _GLOBAL)
    assert reader.events == [*initial_events, ("counts", subject.admin_id if subject else None, timedelta(minutes=2))]


@pytest.mark.asyncio
async def test_missing_named_and_missing_global_read_different_dependencies():
    reader = MetricsReader()
    reader.admin = None
    reader.global_bandwidth = None
    owner = MetricsViewer(_OWN, True, False, False)
    with pytest.raises(MetricsAdminNotFoundError):
        await read_subscription_metrics(reader, owner, "absent")
    assert reader.events == [("named", "absent")]
    with pytest.raises(GlobalBandwidthMissingError):
        await read_subscription_metrics(reader, owner, None)
    assert reader.events[1:] == ["global", ("counts", None, timedelta(minutes=2))]


@pytest.mark.asyncio
async def test_scoped_principal_can_have_no_db_id_without_traversing_global_usage():
    viewer = MetricsViewer(MetricsSubject(None, 12), False, False, False)
    reader = MetricsReader()
    got = await read_subscription_metrics(reader, viewer, "peer")
    assert got.bandwidth == Bandwidth(0, 12)
    assert reader.events == [("counts", None, timedelta(minutes=2))]


class WorkerReader:
    def __init__(self, registrations, nats):
        self.events = []
        self.registrations = registrations
        self.nats = nats

    def scheduler_enabled(self):
        self.events.append("enabled")
        return self.nats

    async def probe_scheduler(self):
        self.events.append("probe")
        return WorkerStatus("down", 12, "fixture timeout")

    def now(self):
        self.events.append("now")
        return _NOW

    async def read_node_heartbeats(self):
        self.events.append("select")
        return self.registrations


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("registrations", "expected"),
    [
        ([], WorkerStatus("disabled", error="No approved WayLane Nodes")),
        ([NodeHeartbeat("pending", _NOW)], WorkerStatus("disabled", error="No approved WayLane Nodes")),
        ([
            NodeHeartbeat("approved", (_NOW - timedelta(seconds=90)).replace(tzinfo=None)),
            NodeHeartbeat("approved", (_NOW - timedelta(seconds=90)).astimezone(timezone(timedelta(hours=3)))),
            NodeHeartbeat("pending", None),
        ], WorkerStatus("ok")),
        ([
            NodeHeartbeat("approved", _NOW),
            NodeHeartbeat("approved", _NOW - timedelta(seconds=90, microseconds=1)),
        ], WorkerStatus("down", error="One or more approved Nodes have stale WSS telemetry")),
        ([
            NodeHeartbeat("approved", None),
        ], WorkerStatus("down", error="One or more approved Nodes have stale WSS telemetry")),
    ],
)
@pytest.mark.parametrize("nats", [False, True])
async def test_worker_health_exact_cutoff_flows_independently_of_scheduler(registrations, expected, nats):
    port = WorkerReader(registrations, nats)
    statuses = await read_worker_health(port)
    assert statuses.node == expected
    assert statuses.scheduler == (WorkerStatus("down", 12, "fixture timeout") if nats else WorkerStatus("disabled"))
    assert port.events == ["enabled", *(["probe"] if nats else []), "now", "select"]
