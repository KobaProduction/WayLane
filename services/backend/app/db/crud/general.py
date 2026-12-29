from datetime import UTC, datetime, timedelta

from sqlalchemy import String, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import JWT, System
from app.models.stats import Period

MYSQL_FORMATS = {
    Period.minute: "%Y-%m-%d %H:%i:00",
    Period.hour: "%Y-%m-%d %H:00:00",
    Period.day: "%Y-%m-%d 00:00:00",
    Period.month: "%Y-%m-01 00:00:00",
}

def _build_trunc_expression(
    db: AsyncSession,
    period: Period,
    column,
    start: datetime | None = None,
):
    """
    Builds the appropriate truncation SQL expression based on dialect and period.

    The correct approach for timezone-aware truncation is:
    1. Convert UTC timestamp to target timezone
    2. Truncate in the target timezone
    3. Return result as naive timestamp representing wall-clock time in target timezone

    Args:
        db: Database session
        period: Time period for truncation (minute, hour, day, month)
        column: Database column to truncate (assumed to be in UTC)
        start: Start datetime for timezone-aware grouping (uses its timezone if provided)

    Returns:
        SQL expression for truncation that returns naive timestamps/strings
        representing wall-clock time in the target timezone
    """
    dialect = db.bind.dialect.name
    tz_offset, tz_minutes = _truncation_offsets(start)
    if dialect == "postgresql":
        return _postgresql_trunc(column, period, tz_minutes)
    if dialect == "mysql":
        return _mysql_trunc(column, period, tz_offset)
    raise ValueError(f"Unsupported dialect: {dialect}")


def _truncation_offsets(start: datetime | None) -> tuple[str | None, int | None]:
    offset = start.tzinfo.utcoffset(start) if start and start.tzinfo else None
    if not offset:
        return None, None
    seconds = int(offset.total_seconds())
    hours, remainder = divmod(abs(seconds), 3600)
    sign = "+" if seconds >= 0 else "-"
    return f"{sign}{hours:02d}:{remainder // 60:02d}", seconds // 60


def _postgresql_trunc(column, period: Period, minutes: int | None):
    # Convert the UTC column to wall-clock time before grouping it in that timezone.
    # Add the offset to UTC wall time so negative intervals can span a day.
    adjusted = func.timezone("UTC", column) + timedelta(minutes=minutes or 0)
    return func.date_trunc(period.value, adjusted)


def _mysql_trunc(column, period: Period, offset: str | None):
    adjusted = func.convert_tz(column, "+00:00", offset) if offset else column
    return func.date_format(adjusted, MYSQL_FORMATS[period])


def _get_next_period_boundary(dt: datetime, period: Period) -> datetime:
    """
    Get the next period boundary after (or at) the given datetime.

    This is used to find the first COMPLETE bucket to include when start time
    is not aligned to a period boundary.

    Args:
        dt: Datetime to find next boundary for
        period: Period to use for boundary calculation

    Returns:
        Datetime at the next period boundary (or same if already on boundary)

    Examples:
        >>> tehran_tz = timezone(timedelta(hours=3, minutes=30))
        >>> _get_next_period_boundary(
        ...     datetime(2026, 5, 9, 14, 2, 37, tzinfo=tehran_tz),
        ...     Period.hour
        ... )
        datetime(2026, 5, 9, 15, 0, 0, tzinfo=tehran_tz)

        >>> _get_next_period_boundary(
        ...     datetime(2026, 5, 9, 14, 0, 0, tzinfo=tehran_tz),
        ...     Period.hour
        ... )
        datetime(2026, 5, 9, 14, 0, 0, tzinfo=tehran_tz)
    """
    if period == Period.minute:
        floor = dt.replace(second=0, microsecond=0)
        return floor + timedelta(minutes=1) if dt.second or dt.microsecond else floor
    if period == Period.hour:
        floor = dt.replace(minute=0, second=0, microsecond=0)
        return floor + timedelta(hours=1) if dt.minute or dt.second or dt.microsecond else floor
    if period == Period.day:
        floor = dt.replace(hour=0, minute=0, second=0, microsecond=0)
        return floor + timedelta(days=1) if dt.hour or dt.minute or dt.second or dt.microsecond else floor
    if period == Period.month:
        return _next_month_boundary(dt)
    return dt


def _next_month_boundary(dt: datetime) -> datetime:
    if dt.day == 1 and not (dt.hour or dt.minute or dt.second or dt.microsecond):
        return dt.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    if dt.month == 12:
        return datetime(dt.year + 1, 1, 1, 0, 0, 0, tzinfo=dt.tzinfo)
    return datetime(dt.year, dt.month + 1, 1, 0, 0, 0, tzinfo=dt.tzinfo)


def get_complete_period_start_for_filter(start: datetime | None, period: Period) -> datetime | None:
    """
    Convert start datetime to the first complete period boundary in UTC for DB filtering.

    If `start` is timezone-aware, this rounds up to the next complete boundary and converts
    it to UTC. Offset-free values are interpreted as UTC.
    """
    if start is None:
        return None

    if start.tzinfo:
        return to_utc_for_filter(_get_next_period_boundary(start, period))

    return to_utc_for_filter(start)


def attach_timezone_to_period_start(row_dict: dict, target_tz, dialect: str | None = None) -> None:
    """
    Attach timezone info to period_start in the row dictionary.

    Handles both string and datetime types. If period_start is a string,
    it will be parsed to datetime first.

    Args:
        row_dict: Dictionary containing 'period_start' key
        target_tz: Timezone to attach to the period_start
        dialect: Database dialect name (for handling dialect-specific formats)
    """
    period_start = row_dict.get("period_start")
    if period_start is None or target_tz is None:
        return
    if isinstance(period_start, str):
        period_start = _parse_period_start(period_start)
    if isinstance(period_start, datetime):
        # The truncated value is already local wall-clock time. Stamp its timezone, not convert.
        row_dict["period_start"] = period_start.replace(tzinfo=target_tz)


PERIOD_START_FORMATS = (
    "%Y-%m-%d %H:%M:%S",
    "%Y-%m-%d %H:%M:00",
    "%Y-%m-%d %H:00:00",
    "%Y-%m-%d 00:00:00",
    "%Y-%m-01 00:00:00",
    "%Y-01-01 00:00:00",
)


def _parse_period_start(value: str) -> datetime | None:
    cleaned = value.replace("Z", "").replace("+00:00", "").strip()
    for fmt in PERIOD_START_FORMATS:
        try:
            return datetime.strptime(cleaned, fmt).replace(tzinfo=UTC)
        except ValueError:
            continue
        except AttributeError:
            return None
    try:
        return datetime.fromisoformat(cleaned)
    except (ValueError, AttributeError):
        return None


def to_utc_for_filter(dt: datetime | None) -> datetime | None:
    """Bind aware instants to timestamptz, even when the host uses another timezone."""
    if dt is None:
        return None
    return dt.astimezone(UTC) if dt.tzinfo else dt.replace(tzinfo=UTC)


def json_extract(db: AsyncSession, column, path: str):
    """
    Args:
        column: The JSON column in your model
        path: JSON path (e.g., '$.theme')
    """
    dialect = db.bind.dialect.name
    match dialect:
        case "postgresql":
            keys = path.replace("$.", "").split(".")
            expr = column
            for key in keys:
                expr = expr.op("->>")(key) if key == keys[-1] else expr.op("->")(key)
            return expr.cast(String)
        case "mysql":
            return func.json_unquote(func.json_extract(column, path)).cast(String)


def build_json_proxy_settings_search_condition(db: AsyncSession, column, value: str):
    """
    Builds a condition to search JSON column for UUIDs or passwords.
    Supports PostgreSQL and MySQL.
    """
    return or_(
        *[
            json_extract(db, column, field) == value
            for field in ("$.vmess.id", "$.vless.id", "$.trojan.password", "$.shadowsocks.password")
        ],
    )


async def get_system_usage(db: AsyncSession) -> System:
    """
    Retrieves system usage information.

    Args:
        db (AsyncSession): Database session.

    Returns:
        System: System usage information.
    """
    return (await db.execute(select(System))).scalar_one_or_none()


async def get_jwt_secret_key(db: AsyncSession) -> str:
    """
    Retrieves the JWT secret key.

    Args:
        db (AsyncSession): Database session.

    Returns:
        str: JWT secret key.
    """
    return (await db.execute(select(JWT))).scalar_one_or_none().secret_key
