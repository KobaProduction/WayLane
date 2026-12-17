from .domain import (
    NODE_HEARTBEAT_MAX_AGE,
    SUBSCRIPTION_ONLINE_WINDOW,
    Bandwidth,
    MetricsViewer,
    SubscriptionMetrics,
    WorkerStatus,
    WorkerStatuses,
    node_heartbeat_status,
    select_metrics_scope,
)
from .ports import SubscriptionMetricsReader, WorkerHealthReader


class MetricsAdminNotFoundError(Exception):
    pass


class GlobalBandwidthMissingError(Exception):
    pass


async def read_subscription_metrics(
    reader: SubscriptionMetricsReader, viewer: MetricsViewer, username: str | None
) -> SubscriptionMetrics:
    scope = select_metrics_scope(viewer, username)
    subject = viewer.subject if scope == "self" else None
    if scope == "named" and username:
        subject = await reader.find_admin(username)
        if subject is None:
            raise MetricsAdminNotFoundError(username)

    bandwidth = await reader.read_global_bandwidth() if subject is None else Bandwidth(0, subject.used_traffic)
    counts = await reader.count_subscriptions(subject.admin_id if subject else None, SUBSCRIPTION_ONLINE_WINDOW)
    if bandwidth is None:
        raise GlobalBandwidthMissingError("System usage row is missing")
    return SubscriptionMetrics(counts, bandwidth)


async def read_worker_health(reader: WorkerHealthReader) -> WorkerStatuses:
    scheduler = await reader.probe_scheduler() if reader.scheduler_enabled() else WorkerStatus("disabled")
    cutoff = reader.now() - NODE_HEARTBEAT_MAX_AGE
    registrations = await reader.read_node_heartbeats()
    return WorkerStatuses(scheduler, node_heartbeat_status(registrations, cutoff))
