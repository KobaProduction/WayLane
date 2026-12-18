"""Serialize observed bytes losslessly; absent buckets are unknown, not zero."""

from datetime import UTC, datetime, timedelta

from .domain import Ranking, incomplete_period
from .ports import TrafficReader


def timestamp(value: datetime | str) -> datetime:
    parsed = datetime.fromisoformat(value) if isinstance(value, str) else value
    return parsed.astimezone(UTC) if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def byte_counts(row: dict) -> dict:
    up, down = int(row["upload"] or 0), int(row["download"] or 0)
    return {
        "upload": str(up),
        "download": str(down),
        "total_bytes": str(up + down),
        "sample_count": row["samples"] or 0,
    }


def ranking_row(row: dict) -> dict:
    key = str(row["entity_id"])
    return {"id": key, "name": row["name"] or key, "status": row["status"], **byte_counts(row)}


def chart(rows: list[dict], plan: Ranking, now: datetime) -> list[dict]:
    window = plan.filters.window
    if window is None:
        return []
    points = []
    for row in rows:
        start = timestamp(row["period_start"])
        partial = incomplete_period(start, plan.period, window, now)
        points.append({"period_start": start, **byte_counts(row), "incomplete": partial})
    return points


def totals(row: dict) -> dict:
    counts = byte_counts(row)
    first, last = row["first_observed"], row["last_observed"]
    return {
        "total_groups": row["total_groups"],
        "total_upload": counts["upload"],
        "total_download": counts["download"],
        "total_bytes": counts["total_bytes"],
        "sample_count": counts["sample_count"],
        "coverage_start": timestamp(first) if first is not None else None,
        "coverage_end": timestamp(last) + timedelta(hours=1) if last is not None else None,
    }


async def report(reader: TrafficReader, plan: Ranking, now: datetime) -> dict:
    rows, summary, observations = await reader.read(plan)
    window = plan.filters.window
    return {
        "group_by": plan.group_by,
        "period": plan.period,
        "limit": plan.limit,
        "offset": plan.offset,
        "start": window.start if window else None,
        "end": window.end if window else None,
        "rows": [ranking_row(row) for row in rows],
        "has_more": plan.offset + len(rows) < summary["total_groups"],
        "buckets": chart(observations, plan, now),
        **totals(summary),
        "source": "node_agent_xray_usage_hours",
        "granularity": "observation_utc_hour",
        "direction_available": True,
        "billing_authoritative": False,
    }
