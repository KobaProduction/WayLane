from datetime import UTC, datetime, timedelta, timezone

import pytest

from app.reporting_period.domain import (
    ensure_datetime_timezone,
    fix_datetime_timezone,
    normalize_reporting_dates,
    reporting_date_issues,
)

LOCAL = timezone(timedelta(hours=3, minutes=30))


def test_timezone_is_supplied_without_converting_an_aware_wall_clock():
    aware = datetime(2026, 12, 17, 12, tzinfo=LOCAL)
    assert fix_datetime_timezone(aware) is aware
    assert ensure_datetime_timezone(aware, UTC) is aware
    assert ensure_datetime_timezone("2026-12-17T12:00:00", LOCAL) == aware
    assert fix_datetime_timezone("2026-12-17T12:00:00").tzinfo is UTC


def test_timestamp_parser_keeps_its_distinct_public_range_error():
    with pytest.raises(ValueError, match="^timestamp is out of range$"):
        fix_datetime_timezone(10**100)
    with pytest.raises((OverflowError, OSError, ValueError)) as original:
        ensure_datetime_timezone(10**100)
    assert str(original.value) != "timestamp is out of range"


def test_default_window_reads_clock_once_for_each_absent_side():
    first = datetime(2026, 12, 17, 12, tzinfo=UTC)
    second = first + timedelta(microseconds=5)
    clock = iter((first, second))
    start, end = normalize_reporting_dates(None, None, True, now=clock.__next__)
    assert start == first - timedelta(days=30)
    assert end == second


def test_zero_epoch_and_empty_input_keep_existing_window_semantics():
    clock = iter(())
    assert normalize_reporting_dates(0, "", False, now=clock.__next__) == (None, None)
    assert ensure_datetime_timezone(0) == datetime(1970, 1, 1, tzinfo=UTC)


def test_same_zone_error_precedes_inversion_without_coercing_either_time():
    start = datetime(2026, 12, 18, 12, tzinfo=LOCAL)
    end = datetime(2026, 12, 17, 12, tzinfo=UTC)
    assert list(reporting_date_issues(start, end)) == [
        "Start and end dates must have the same timezone",
        "Start date must be before end date",
    ]
    assert list(reporting_date_issues(start, start)) == []
    assert list(reporting_date_issues(None, end)) == []
