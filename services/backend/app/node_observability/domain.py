"""Operator-facing node projections. Counters are cumulative observations, never link speed."""

from collections import defaultdict
from datetime import UTC, timedelta


class InvalidScope(ValueError):
    """The requested range or identity is invalid."""


class WindowTooLarge(Exception):
    """The bounded projection would omit records."""


class NodeMissing(Exception):
    """Requested node does not exist."""


def bounded(rows, maximum, message):
    if len(rows) > maximum:
        raise WindowTooLarge(message)
    return rows


def public_assignment(row, apply_available: bool):
    config = row["config"] if isinstance(row["config"], dict) else {}
    outbounds = config.get("outbounds") if isinstance(config.get("outbounds"), list) else []
    tags = sorted({item["tag"] for item in outbounds if isinstance(item, dict)
                   and isinstance(item.get("tag"), str) and item["tag"]})
    return {"node_uuid": row["node_uuid"], "display_name": row["display_name"],
            "registration_status": row["registration_status"], "runtime_status": row["runtime_status"],
            "apply_available": apply_available,
            "generation": row["generation"], "applied_generation": row["applied_generation"],
            "outbound_tags": tags[:256], "latency_supported": False}


def public_event(row):
    details = {key: row[key] for key in ("operation", "error_code") if row.get(key)}
    return {**details, "event_uuid": row["event_uuid"], "timestamp": row["created_at"],
            "kind": row["kind"], "status": row["status"], "core_id": row["core_id"], "generation": row["generation"]}


HEARTBEAT_TTL = timedelta(seconds=90)


def summary_rows(registrations, counters, now):
    totals = defaultdict(lambda: [0, 0])
    for counter in counters:
        total = totals[counter["node_uuid"]]
        total[0] += counter["total_uplink"]
        total[1] += counter["total_downlink"]
    return [_summary_row(row, totals[row["node_uuid"]], now - HEARTBEAT_TTL) for row in registrations]


def _summary_row(row, totals, cutoff):
    seen = row["last_seen_at"]
    if seen is not None and seen.tzinfo is None:
        seen = seen.replace(tzinfo=UTC)
    metrics = row["machine_metrics"] if isinstance(row["machine_metrics"], dict) else {}
    return {"node_uuid": row["node_uuid"], "display_name": row["display_name"], "status": row["status"],
            "wss_fresh": row["status"] == "approved" and seen is not None and seen >= cutoff,
            "last_seen_at": seen, "machine_metrics_received_at": row.get("machine_metrics_received_at"),
            "cpu_logical_count": metrics.get("cpu_logical_count"),
            "memory_total_bytes": metrics.get("memory_total_bytes"),
            "memory_available_bytes": metrics.get("memory_available_bytes"), "uptime_seconds": metrics.get("uptime_seconds"),
            "total_uplink": str(totals[0]), "total_downlink": str(totals[1])}


def hour_row(row):
    return {"node_uuid": row["node_uuid"], "subscription_uuid": row["subscription_uuid"],
            "bucket_start": row["bucket_start"], "uplink": str(row["uplink"]), "downlink": str(row["downlink"])}


def sample(row):
    return {"subscription_uuid": row["subscription_uuid"], "total_uplink": str(row["total_uplink"]),
            "total_downlink": str(row["total_downlink"]), "epoch_started_at": row["epoch_started_at"],
            "observed_at": row["observed_at"]}


def blaze_observation(row):
    return {key: row[key] for key in ("node_uuid", "epoch", "subscription_uuid", "generation",
                                      "uplink", "downlink", "observed_at", "lease_expires_at")}
