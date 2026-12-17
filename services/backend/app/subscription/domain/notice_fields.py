"""Resolve each notice field independently in source and language precedence."""

from collections.abc import Callable, Iterable, Mapping


def resolve_notice_fields(
    preferred: str, candidates: Callable[[str], Iterable[tuple[str, Mapping[str, object] | None]]],
) -> tuple[dict[str, object], dict[str, str]]:
    fields, sources = {}, {}
    for locale in dict.fromkeys((preferred, "en")):
        for origin, candidate in candidates(locale):
            if candidate is not None:
                _take_notice_fields(fields, sources, candidate, f"{origin}/{locale}")
    return fields, sources


def _take_notice_fields(fields: dict, sources: dict, candidate: Mapping[str, object], source: str) -> None:
    for key, value in candidate.items():
        if key not in fields:
            fields[key] = value
            sources[key] = source
