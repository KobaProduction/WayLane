"""Consistent formatting and placement for operator-provided delivery headers."""

import base64
import json
from collections.abc import Callable, Mapping

type FormatVariables = Mapping[str, str | int | float]

_ENCODED = {"announce", "profile-title"}
_HTTP_ONLY = {"content-disposition", "cache-control", "providerid", "new-url", "sub-info-text"}


def stringify_header(value: object, variables: FormatVariables) -> str:
    if isinstance(value, str):
        field = value.strip()
        if not field:
            return ""
        try:
            return field.format_map(variables)
        except ValueError, KeyError:
            return field
    if isinstance(value, (dict, list, tuple, bool, int, float)):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return str(value).strip()


def format_headers(
    configured: Mapping[str, object] | None, variables: FormatVariables,
    encode_title: Callable[[str], str],
) -> dict[str, str]:
    headers: dict[str, str] = {}
    for raw_name, raw_value in (configured or {}).items():
        name = str(raw_name).strip()
        normalized = name.lower()
        # new-url has one trusted system-level writer.
        if not name or normalized in {"new-url", "sub-info-text"} or raw_value is None:
            continue
        field = stringify_header(raw_value, variables)
        if not field:
            continue
        if normalized in _ENCODED:
            field = encode_title(field)
        headers["providerid" if normalized == "providerid" else name] = field
    return headers


def place_headers(headers: dict[str, str], *, in_body: bool) -> tuple[dict[str, str], list[str]]:
    if not in_body:
        return headers, []
    http: dict[str, str] = {}
    inline: list[str] = []
    for key, value in headers.items():
        if key.lower() in _HTTP_ONLY:
            http[key] = value
        else:
            inline.append(f"#{key}: {value}")
    return http, inline


def inject_body_placement(conf: str | bytes, lines: list[str], placement: str, as_base64: bool) -> str | bytes:
    if isinstance(conf, bytes) or not lines:
        return conf

    block = "\n".join(lines)
    if as_base64:
        try:
            decoded = base64.b64decode(conf).decode()
        except ValueError, UnicodeDecodeError:
            return conf
        merged = f"{block}\n{decoded}" if placement == "body_start" else f"{decoded}\n{block}"
        return base64.b64encode(merged.encode()).decode()

    return f"{block}\n{conf}" if placement == "body_start" else f"{conf}\n{block}"
