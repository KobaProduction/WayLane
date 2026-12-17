from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID

MATRIX_LIMIT = 1500
HISTORY_LIMIT = 8000
SERIES_LIMIT = 12
DEVICE_GROUP_LIMIT = 40
RECENT_DEVICE_LIMIT = 100
CATALOG_SUBSCRIPTION_LIMIT = 5000
CATALOG_NODE_LIMIT = 500

Period = Literal["hour", "day"]
HistorySource = Literal["node_subscription_usages", "node_usages"]
SeriesDimension = Literal["subscription", "node"]


class InvalidReport(ValueError):
    """The requested date range, filter, or series subject is invalid."""


@dataclass(frozen=True)
class ReportWindow:
    start: datetime
    end: datetime


@dataclass(frozen=True)
class TrafficFilters:
    window: ReportWindow | None
    node_id: int | None
    subscription_uuid: UUID | None
    excluded_nodes: set[int]
    excluded_subscriptions: set[UUID]


@dataclass(frozen=True)
class MatrixPlan:
    filters: TrafficFilters
    status: str | None


@dataclass(frozen=True)
class HistoryPlan:
    window: ReportWindow
    period: Period
    selected_nodes: set[int]
    excluded_nodes: set[int]
    excluded_subscriptions: set[UUID]
    source: HistorySource

    @property
    def direction_available(self) -> bool:
        return self.source == "node_usages"


@dataclass(frozen=True)
class SeriesPlan:
    filters: TrafficFilters
    period: Period
    dimension: SeriesDimension


@dataclass(frozen=True)
class RankedSeries:
    id: UUID | int
    name: UUID | str
    total_bytes: int


def report_window(
    start: datetime | None, end: datetime | None, clock: Callable[[], datetime]
) -> ReportWindow:
    finish = end or clock()
    if finish.tzinfo is None:
        raise InvalidReport("End date must include timezone")
    begin = start or finish - timedelta(days=30)
    if begin.tzinfo is None:
        raise InvalidReport("Start date must include timezone")
    begin = begin.astimezone(UTC)
    finish = finish.astimezone(UTC)
    if begin >= finish or finish - begin > timedelta(days=366):
        raise InvalidReport("Choose an increasing interval of up to 366 days")
    if finish > clock() + timedelta(days=1):
        raise InvalidReport("End date is too far in the future")
    return ReportWindow(begin, finish)


def report_node_ids(raw: str | None, *, maximum: int = 200) -> set[int]:
    if not raw:
        return set()
    parts = [part.strip() for part in raw.split(",")]
    try:
        if not parts or any(not part.isdigit() for part in parts):
            raise ValueError()
        result = {int(value) for value in parts}
    except ValueError as exc:
        raise InvalidReport("IDs must be comma-separated positive integers") from exc
    if not result or len(result) > maximum or any(value <= 0 for value in result):
        raise InvalidReport(f"Select 1–{maximum} positive IDs")
    return result


def report_subscription_ids(raw: str | None, *, maximum: int = 200) -> set[UUID]:
    if not raw:
        return set()
    parts = [part.strip() for part in raw.split(",")]
    if len(parts) > maximum or any(not part for part in parts):
        raise InvalidReport(f"Select 1–{maximum} subscription UUIDs")
    try:
        identifiers = {UUID(part) for part in parts}
    except ValueError as exc:
        raise InvalidReport("Subscription UUID list is invalid") from exc
    if any(identifier.version != 4 for identifier in identifiers):
        raise InvalidReport("Only UUIDv4 subscription identities are accepted")
    return identifiers


def traffic_filters(
    window: ReportWindow | None, node_id: int | None, subscription_uuid: UUID | None,
    exclude_node_ids: str | None, exclude_subscription_uuids: str | None,
) -> TrafficFilters:
    return TrafficFilters(
        window, node_id, subscription_uuid, report_node_ids(exclude_node_ids),
        report_subscription_ids(exclude_subscription_uuids),
    )


def matrix_plan(filters: TrafficFilters, status: str | None) -> MatrixPlan:
    if status and status not in {"active", "disabled", "on_hold", "limited", "expired"}:
        raise InvalidReport("Unknown subscription status")
    return MatrixPlan(filters, status)


def history_plan(
    window: ReportWindow, period: Period, node_ids: str | None,
    exclude_node_ids: str | None, exclude_subscription_uuids: str | None,
) -> HistoryPlan:
    selected_nodes = report_node_ids(node_ids, maximum=20)
    excluded_nodes = report_node_ids(exclude_node_ids)
    excluded_subscriptions = report_subscription_ids(exclude_subscription_uuids)
    source: HistorySource = "node_subscription_usages" if excluded_subscriptions else "node_usages"
    return HistoryPlan(window, period, selected_nodes, excluded_nodes, excluded_subscriptions, source)


def series_dimension(node_id: int | None, subscription_uuid: UUID | None) -> SeriesDimension:
    if subscription_uuid is None and node_id is None:
        raise InvalidReport("Select a subscription or node to see detailed history")
    return "subscription" if subscription_uuid is None else "node"
