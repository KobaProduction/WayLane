"""Validate IANA browser time zones at the report boundary."""

from datetime import UTC, tzinfo
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException


def report_timezone(timezone: str = "UTC") -> tzinfo:
    if timezone == "UTC":
        return UTC
    try:
        if len(timezone) > 100 or timezone.startswith(("right/", "posix/")):
            raise ValueError
        return ZoneInfo(timezone)
    except (ValueError, ZoneInfoNotFoundError) as exc:
        raise HTTPException(422, "Unknown report time zone") from exc
