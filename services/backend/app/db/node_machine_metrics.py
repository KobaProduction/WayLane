"""Storage encoding for the latest accepted machine report, not a series."""

from datetime import datetime
from typing import Any

_RECEIPT_KEY = "_panel_received_at"


def stored_machine_metrics(metrics: dict[str, Any], received_at: datetime) -> dict[str, Any]:
    return {**metrics, _RECEIPT_KEY: received_at.isoformat()}


def _receipt_time(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        received_at = datetime.fromisoformat(value)
    except ValueError:
        return None
    return received_at if received_at.tzinfo is not None else None


def read_machine_metrics(value: object) -> tuple[dict[str, Any] | None, datetime | None]:
    if not isinstance(value, dict):
        return None, None
    metrics = dict(value)
    return metrics, _receipt_time(metrics.pop(_RECEIPT_KEY, None))


def registration_observation(row):
    metrics, received_at = read_machine_metrics(row["machine_metrics"])
    return dict(row, machine_metrics=metrics, machine_metrics_received_at=received_at)
