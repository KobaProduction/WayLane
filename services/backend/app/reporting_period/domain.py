"""Timezone-preserving date parsing and calendar-window admission."""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta, tzinfo

type DateInput = datetime | int | str | None


def _with_timezone(value: datetime, default_tz: tzinfo) -> datetime:
    return value.replace(tzinfo=default_tz) if value.tzinfo is None else value


def fix_datetime_timezone(value: datetime | int | str) -> datetime:
    """Interpret naive database/input values as UTC; keep aware wall-clock time."""
    if isinstance(value, datetime):
        return _with_timezone(value, UTC)
    if isinstance(value, int):
        try:
            return datetime.fromtimestamp(value, tz=UTC)
        except (OverflowError, OSError, ValueError):
            raise ValueError("timestamp is out of range")
    if isinstance(value, str):
        return _with_timezone(datetime.fromisoformat(value), UTC)
    raise ValueError("input can be datetime or timestamp")


def ensure_datetime_timezone(value: datetime | int | str, default_tz: tzinfo = UTC) -> datetime:
    """Supply a default zone without converting a timestamp already in its own zone."""
    if isinstance(value, datetime):
        return _with_timezone(value, default_tz)
    if isinstance(value, int):
        return datetime.fromtimestamp(value, tz=default_tz)
    if isinstance(value, str):
        return _with_timezone(datetime.fromisoformat(value), default_tz)
    raise ValueError("input can be datetime, timestamp, or ISO string")


def normalize_reporting_dates(
    start: DateInput, end: DateInput, set_default_values: bool, *, now: Callable[[], datetime]
) -> tuple[datetime | None, datetime | None]:
    start_date = ensure_datetime_timezone(start) if start else None
    end_date = ensure_datetime_timezone(end) if end else None
    if set_default_values and not start_date:
        start_date = now() - timedelta(days=30)
    if set_default_values and not end_date:
        end_date = now()
    return start_date, end_date


def reporting_date_issues(start: datetime | None, end: datetime | None) -> Iterator[str]:
    """Yield at most two issues in public error order, deferring each check until needed."""
    if not start or not end:
        return
    if start.tzinfo != end.tzinfo:
        yield "Start and end dates must have the same timezone"
    if end < start:
        yield "Start date must be before end date"
