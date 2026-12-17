"""Order usage persistence so billing, observations and refresh requests commit together."""

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from uuid import UUID

from app.xray_traffic.domain import Bytes, Cursor, Sample, accept_sample, quota_crossed
from app.xray_traffic.ports import TrafficStore


@dataclass
class Report:
    billing: bool
    managed: bool
    updated: int = 0
    ignored: int = 0
    billed: int = 0
    observed: Bytes = field(default_factory=lambda: Bytes(0, 0))
    reconcile: bool = False


async def _apply_sample(
    store: TrafficStore, report: Report, sample: Sample, epoch: datetime, now: datetime,
    previous: Cursor | None, eligible: bool,
) -> None:
    accepted = accept_sample(epoch, sample.counters, previous, eligible)
    if accepted is None:
        report.ignored += 1
        return
    if accepted.charge:
        old_used, limit = await store.charge_usage(sample.subscription, accepted.charge, now)
        report.reconcile |= quota_crossed(old_used, limit, accepted.charge)
    if accepted.observed != Bytes(0, 0):
        await store.add_hourly_usage(sample.subscription, accepted.observed, now)
    await store.write_cursor(sample.subscription, accepted.cursor, now, previous is not None)
    report.updated += 1
    report.billed += accepted.charge
    report.observed += accepted.observed


async def _apply_known_samples(
    store: TrafficStore, report: Report, samples: tuple[Sample, ...], epoch: datetime,
    now: datetime, known: set[UUID], cursors: dict[UUID, Cursor], eligible: set[UUID],
) -> None:
    for sample in samples:
        sid = sample.subscription
        if sid not in known:
            report.ignored += 1
            continue
        await _apply_sample(store, report, sample, epoch, now, cursors.get(sid), sid in eligible)


async def record_traffic(
    store: TrafficStore, epoch: datetime, samples: tuple[Sample, ...], clock: Callable[[], datetime],
) -> Report:
    subscriptions = tuple(sample.subscription for sample in samples)
    billing, managed = await store.lock_reporting_scope(subscriptions)
    if not managed:
        return Report(billing=False, managed=False, ignored=len(samples))
    known = await store.known_subscriptions(subscriptions)
    cursors = await store.lock_cursors(subscriptions)
    now = clock()
    eligible = await store.billing_subscriptions(subscriptions, now) if billing else set()
    report = Report(billing, managed)
    await _apply_known_samples(store, report, samples, epoch, now, known, cursors, eligible)
    if report.reconcile:
        await store.request_reconcile()
    await store.commit()
    return report
