"""Cumulative traffic rules and transaction ordering without database imports."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest

from app.xray_traffic.application import record_traffic
from app.xray_traffic.domain import MAX_TOTAL_BYTES, Bytes, Cursor, Sample, accept_sample

NOW = datetime(2026, 12, 17, tzinfo=UTC)
SUBSCRIPTION = UUID(int=1)
UNKNOWN = UUID(int=2)


def test_rollover_preserves_cumulative_bytes_and_rejects_stale_or_decreasing_samples():
    cursor = Cursor(NOW.replace(tzinfo=None), Bytes(90, 60), Bytes(200, 300), True, Bytes(200, 300))
    assert accept_sample(NOW - timedelta(seconds=1), Bytes(95, 65), cursor, True) is None
    assert accept_sample(NOW, Bytes(89, 61), cursor, True) is None
    advanced = accept_sample(NOW + timedelta(seconds=1), Bytes(3, 5), cursor, True)
    assert advanced.observed == Bytes(3, 5)
    assert advanced.cursor.totals == Bytes(203, 305)
    assert advanced.charge == 8


def test_reenabling_billing_starts_a_baseline_and_storage_overflow_is_ignored():
    previous = Cursor(NOW, Bytes(90, 60), Bytes(200, 300), False, Bytes(200, 300))
    advanced = accept_sample(NOW, Bytes(100, 70), previous, True)
    assert advanced.charge == 0
    assert advanced.cursor.accounted == Bytes(210, 310)
    limit = Cursor(NOW, Bytes(0, 0), Bytes(MAX_TOTAL_BYTES, 0), True, Bytes(MAX_TOTAL_BYTES, 0))
    assert accept_sample(NOW, Bytes(1, 0), limit, True) is None


class Store:
    def __init__(self, *, managed=True, fail=False):
        self.events = []
        self.managed = managed
        self.fail = fail

    async def lock_reporting_scope(self, subscriptions):
        self.events.append("scope")
        assert subscriptions[0] == SUBSCRIPTION
        return self.managed

    async def known_subscriptions(self, subscriptions):
        self.events.append("known")
        return {SUBSCRIPTION}

    async def lock_cursors(self, subscriptions):
        self.events.append("cursors")
        return {SUBSCRIPTION: Cursor(NOW, Bytes(5, 5), Bytes(5, 5), True, Bytes(5, 5))}

    async def billing_subscriptions(self, subscriptions, now):
        self.events.append("eligible")
        return {SUBSCRIPTION}

    async def charge_usage(self, subscription, charge, now):
        assert charge == 10
        self.events.append("charge")
        return 95, 100

    async def add_hourly_usage(self, subscription, observed, now):
        assert observed == Bytes(5, 5)
        self.events.append("observe")

    async def write_cursor(self, subscription, cursor, now, existing):
        assert existing
        assert cursor.totals == Bytes(10, 10)
        self.events.append("cursor")

    async def request_reconcile(self):
        self.events.append("request")
        if self.fail:
            raise OSError("fixture: failed to persist reconcile intent")

    async def commit(self):
        self.events.append("commit")


@pytest.mark.asyncio
async def test_quota_transition_stages_refresh_before_committing_charges_and_cursors():
    store = Store()
    samples = (Sample(SUBSCRIPTION, Bytes(10, 10)), Sample(UNKNOWN, Bytes(10, 10)))
    report = await record_traffic(store, NOW, samples, lambda: NOW)
    assert (report.updated, report.ignored, report.billed) == (1, 1, 10)
    assert store.events == ["scope", "known", "cursors", "eligible", "charge", "observe", "cursor", "request", "commit"]


@pytest.mark.asyncio
async def test_reconcile_write_failure_cannot_commit_billing_and_unmanaged_nodes_do_not_write():
    samples = (Sample(SUBSCRIPTION, Bytes(10, 10)),)
    failed = Store(fail=True)
    with pytest.raises(OSError, match="failed to persist"):
        await record_traffic(failed, NOW, samples, lambda: NOW)
    assert failed.events[-1] == "request"
    unmanaged = Store(managed=False)
    report = await record_traffic(unmanaged, NOW, samples, lambda: NOW)
    assert (report.managed, report.billed, report.updated, report.ignored) == (False, 0, 0, 1)
    assert unmanaged.events == ["scope"]
