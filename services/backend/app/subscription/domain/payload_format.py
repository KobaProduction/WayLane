"""Remove empty optional fields without changing native list contents."""

from enum import Enum


def _normalized_value(value):
    if isinstance(value, dict):
        return _clean_mapping(value)
    if isinstance(value, list):
        return _clean_list(value)
    return value.value if isinstance(value, Enum) else value


def _clean_list(items: list) -> list:
    values = []
    for item in items:
        if item in (None, ""):
            continue
        value = _normalized_value(item)
        if not isinstance(item, dict) or value:
            values.append(value)
    return values


def _clean_mapping(data: dict) -> dict:
    values = {}
    for key, item in data.items():
        if item in (None, "", 0, []):
            continue
        value = _normalized_value(item)
        if not isinstance(item, dict) or value:
            values[key] = value
    return values


def normalize_and_remove_none_values(data: dict) -> dict:
    """The root can pass through; nested mappings and lists retain distinct empty-value rules."""
    return _clean_mapping(data) if isinstance(data, dict) else data
