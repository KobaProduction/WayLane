"""Decide whether an Xray sample advances diagnostics or billable usage."""

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

MAX_SAMPLE_BYTES = 9_007_199_254_740_991  # Protobuf Struct exact integer bound.
MAX_TOTAL_BYTES = 9_223_372_036_854_775_807  # Postgres BIGINT bound.


@dataclass(frozen=True)
class Bytes:
    uplink: int
    downlink: int

    def __add__(self, other: Bytes) -> Bytes:
        return Bytes(self.uplink + other.uplink, self.downlink + other.downlink)

    def delta_from(self, previous: Bytes) -> Bytes | None:
        delta = Bytes(self.uplink - previous.uplink, self.downlink - previous.downlink)
        return delta if min(delta.uplink, delta.downlink) >= 0 else None

    def exceeds_storage_limit(self) -> bool:
        return max(self.uplink, self.downlink) > MAX_TOTAL_BYTES


@dataclass(frozen=True)
class Cursor:
    epoch: datetime
    counters: Bytes
    totals: Bytes
    billing_ready: bool
    accounted: Bytes


@dataclass(frozen=True)
class Sample:
    subscription: UUID
    counters: Bytes


@dataclass(frozen=True)
class Accepted:
    cursor: Cursor
    observed: Bytes
    charge: int


def _observed_delta(epoch: datetime, counters: Bytes, previous: Cursor | None) -> Bytes | None:
    if previous is None:
        return counters
    old_epoch = previous.epoch
    if old_epoch.tzinfo is None:
        old_epoch = old_epoch.replace(tzinfo=UTC)
    old_epoch = old_epoch.astimezone(UTC)
    if epoch < old_epoch:
        return None
    if epoch > old_epoch:
        return counters
    return counters.delta_from(previous.counters)


def _billable_delta(totals: Bytes, previous: Cursor | None, eligible: bool) -> int | None:
    # First eligible sample establishes a baseline. No read-only bytes are back-billed.
    if not eligible or previous is None or not previous.billing_ready:
        return 0
    delta = totals.delta_from(previous.accounted)
    return delta.uplink + delta.downlink if delta is not None else None


def accept_sample(epoch: datetime, counters: Bytes, previous: Cursor | None, eligible: bool) -> Accepted | None:
    observed = _observed_delta(epoch, counters, previous)
    if observed is None:
        return None
    totals = previous.totals + observed if previous else observed
    if totals.exceeds_storage_limit():
        return None
    charge = _billable_delta(totals, previous, eligible)
    if charge is None:
        return None
    return Accepted(Cursor(epoch, counters, totals, eligible, totals), observed, charge)


def quota_crossed(old_used: int, limit: int | None, charge: int) -> bool:
    return bool(limit and limit > 0 and old_used < limit <= old_used + charge)
