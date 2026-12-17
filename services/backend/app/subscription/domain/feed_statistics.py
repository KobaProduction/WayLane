"""Summarize download history without depending on SQL, API models or transport."""

import re
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime

_AGENT_DELIMITER = re.compile(r"[;/\s\(\)]+")
_VERSION_TOKEN = re.compile(r"v?\d+(?:\.\d+)*", re.IGNORECASE)


@dataclass(frozen=True)
class FeedCount:
    agent: str
    count: int
    start: datetime | None


@dataclass(frozen=True)
class AgentSegment:
    name: str
    count: int
    percentage: float


@dataclass(frozen=True)
class FeedChart:
    total: int
    segments: tuple[AgentSegment, ...]
    periods: tuple[FeedCount, ...]


def client_name(agent: str) -> str:
    for token in _AGENT_DELIMITER.split(agent.strip()):
        if not _VERSION_TOKEN.fullmatch(token) and (name := token.strip("-_")):
            return name
    return "Unknown"


def _agent_totals(rows: Iterable[FeedCount]) -> tuple[dict[str, str], Counter[str]]:
    raw_totals: Counter[str] = Counter()
    for row in rows:
        raw_totals[row.agent] += row.count
    names, counts = {}, Counter()
    for agent, count in raw_totals.items():
        name = client_name(agent)
        key = name.lower()
        names.setdefault(key, name)
        counts[key] += count
    return names, counts


def _agent_periods(rows: Iterable[FeedCount], names: dict[str, str]) -> tuple[FeedCount, ...]:
    counts: Counter[tuple[datetime, str]] = Counter()
    for row in rows:
        if row.start is not None:
            counts[row.start, client_name(row.agent).lower()] += row.count
    ordered = sorted(counts.items(), key=lambda item: item[0][0])
    return tuple(FeedCount(names[key], count, start) for (start, key), count in ordered)


def summarize_feed(rows: list[FeedCount]) -> FeedChart:
    names, counts = _agent_totals(rows)
    total = sum(counts.values())
    segments = tuple(
        AgentSegment(names[key], count, round((count / total) * 100, 2) if total else 0.0)
        for key, count in counts.most_common()
    )
    return FeedChart(total, segments, _agent_periods(rows, names))
