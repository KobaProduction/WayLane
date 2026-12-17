from datetime import UTC, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, literal, select
from sqlalchemy.dialects import mysql, postgresql, sqlite

from app.db.crud.general import (
    _build_trunc_expression,
    attach_timezone_to_period_start,
    get_complete_period_start_for_filter,
)
from app.models.stats import Period

TEHRAN = timezone(timedelta(hours=3, minutes=30))


def _dialect_session(dialect):
    return SimpleNamespace(bind=SimpleNamespace(dialect=dialect))


@pytest.mark.parametrize(
    ("dialect", "timezone_function"), [(postgresql.dialect(), "timezone"), (mysql.dialect(), "convert_tz")]
)
def test_truncation_groups_in_target_time_before_formatting(dialect, timezone_function):
    at = datetime(2026, 12, 31, 23, tzinfo=TEHRAN)
    db = _dialect_session(dialect)
    expression = _build_trunc_expression(db, Period.day, literal("2026-12-31 21:15:00"), at)
    compiled = expression.compile(dialect=dialect)
    assert timezone_function in str(compiled)
    assert "+03:30" in compiled.params.values()


def test_sqlite_wall_clock_grouping_crosses_utc_date():
    source = literal("2026-12-31 21:15:00")
    at = datetime(2026, 12, 31, 23, tzinfo=TEHRAN)
    expr = _build_trunc_expression(_dialect_session(sqlite.dialect()), Period.day, source, at)
    with create_engine("sqlite://").connect() as conn:
        assert conn.scalar(select(expr)) == "2027-01-01 00:00:00"


@pytest.mark.parametrize(
    ("local", "period", "boundary"),
    [
        (datetime(2026, 12, 31, 23, tzinfo=TEHRAN), Period.month, datetime(2026, 12, 31, 20, 30)),
        (datetime(2026, 12, 31, 23, 10, tzinfo=TEHRAN), Period.hour, datetime(2026, 12, 31, 20, 30)),
        (datetime(2026, 12, 31, 23, tzinfo=TEHRAN), Period.hour, datetime(2026, 12, 31, 19, 30)),
    ],
)
def test_complete_period_filter_uses_local_boundary_converted_to_utc(local, period, boundary):
    assert get_complete_period_start_for_filter(local, period) == boundary


@pytest.mark.parametrize("value", ["2026-12-31 00:00:00", datetime(2026, 12, 31, tzinfo=UTC)])
def test_period_result_replaces_driver_timezone_without_clock_conversion(value):
    row = {"period_start": value}
    attach_timezone_to_period_start(row, TEHRAN)
    assert row["period_start"] == datetime(2026, 12, 31, tzinfo=TEHRAN)


def test_period_result_leaves_an_unrecognized_value_unchanged():
    row = {"period_start": "not-a-timestamp"}
    attach_timezone_to_period_start(row, TEHRAN)
    assert row["period_start"] == "not-a-timestamp"
