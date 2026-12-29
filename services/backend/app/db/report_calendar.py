"""Group stored UTC instants by civil day without depending on the DB session zone."""

from datetime import UTC, datetime, time, timedelta, tzinfo

from sqlalchemy import case, func, literal_column


def _midnight(day, zone: tzinfo) -> datetime:
    return datetime.combine(day, time.min, tzinfo=zone).astimezone(UTC)


def _segments(start: datetime, end: datetime, zone: tzinfo):
    # Fixed-offset runs use one expression each. A clock-change day has its own
    # bucket, so both occurrences of a repeated hour count toward the same day.
    day = start.astimezone(zone).date()
    last = end.astimezone(zone).date()
    while day <= last:
        midnight = _midnight(day, zone)
        tomorrow = _midnight(day + timedelta(days=1), zone)
        if tomorrow - midnight != timedelta(days=1):
            yield midnight, tomorrow
        day += timedelta(days=1)


def _fixed_day(dialect, column, instant, zone):
    offset = int(instant.astimezone(zone).utcoffset().total_seconds())
    second = literal_column("SECOND")
    local = func.timestampadd(second, offset, column)
    return func.timestampadd(second, -offset, func.date(local))


def local_day_bucket(dialect, column, start: datetime, end: datetime, zone: tzinfo):
    if dialect == "postgresql":
        return func.date_trunc("day", column, str(zone))
    branches = []
    cursor = start
    for midnight, tomorrow in _segments(start, end, zone):
        if midnight > cursor:
            branches.append((column < midnight, _fixed_day(dialect, column, cursor, zone)))
        branches.append((column < tomorrow, midnight.strftime("%Y-%m-%d %H:%M:%S")))
        cursor = tomorrow
    regular = _fixed_day(dialect, column, cursor, zone)
    return case(*branches, else_=regular) if branches else regular
