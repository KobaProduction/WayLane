"""Compact human-readable byte and duration labels used by subscription views."""

import math
import re
from string import Formatter


def readable_size(size_bytes):
    if not size_bytes or size_bytes <= 0:
        return "0 B"
    size_name = ("B", "KB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB")
    i = math.floor(math.log(size_bytes, 1024))
    p = math.pow(1024, i)
    s = round(size_bytes / p, 2)
    return f"{s} {size_name[i]}"


def readable_duration(seconds: float) -> str:
    """Format a duration (in seconds) as a human-readable string.

    Mirrors :func:`readable_size`: caller always passes seconds, this picks the
    largest natural unit (years, months, days, hours, minutes, seconds) and
    pluralizes correctly.
    """
    if not seconds or seconds <= 0:
        return "0 seconds"

    units = (
        ("year", 31_536_000),  # 365 days
        ("month", 2_592_000),  # 30 days
        ("day", 86_400),
        ("hour", 3_600),
        ("minute", 60),
        ("second", 1),
    )

    for label, factor in units:
        if seconds >= factor:
            amount = seconds / factor
            if amount % 1 == 0:
                amount_int = int(amount)
                return f"{amount_int} {label}" if amount_int == 1 else f"{amount_int} {label}s"
            return f"{amount:.2f} {label}s"

    return f"{seconds} seconds"


# None of these belongs in a host address or URL prefix, and subscription pages print those values
# inside HTML attributes and scripts, where any of them could break out of the markup.
_MARKUP_UNSAFE_CHARS = frozenset("<>\"'`\\")


def has_markup_unsafe_chars(value: str) -> bool:
    """Returns True if value contains a quote, angle bracket, backtick, backslash, whitespace or control character."""
    return any(char in _MARKUP_UNSAFE_CHARS or char.isspace() or not char.isprintable() for char in value)


# Largest width or precision a host format field may use. str.format_map builds the padded result before anything
# can check its size, so "{SUBSCRIPTION_UUID:>1000000000}" would allocate a gigabyte on save and on every subscription render.
MAX_FORMAT_SPEC_NUMBER = 256


def has_oversized_format_spec(value: str) -> bool:
    """Returns True if a format field in value has a width or precision above MAX_FORMAT_SPEC_NUMBER, or a nested
    field (``{SUBSCRIPTION_UUID:>{PAD}}``) whose size is only known when it renders."""
    try:
        specs = [spec for _, field, spec, _ in Formatter().parse(value) if field is not None and spec]
    except ValueError:
        # Unbalanced braces: str.format_map rejects the value before it formats anything
        return False
    for spec in specs:
        if "{" in spec:
            return True
        for number in re.findall(r"\d+", spec):
            digits = number.lstrip("0")
            if len(digits) > len(str(MAX_FORMAT_SPEC_NUMBER)) or int(digits or "0") > MAX_FORMAT_SPEC_NUMBER:
                return True
    return False
