"""Check binary lifecycle report policy without changing the negotiated wire contract."""

import asyncio
from dataclasses import replace
from unittest.mock import call, create_autospec

import pytest

from app.node_lifecycle.application import accept_report
from app.node_lifecycle.domain import Report, ReportState
from app.node_lifecycle.ports import OperationReports

CURRENT = ReportState("operation", 4, "running", "update", "fixture@pinned", 75)
REPORT = Report("node", "operation", 4, "fixture@pinned", "running", "replacing", 75, None, "old@pinned")


@pytest.mark.parametrize(("current", "report"), [
    (None, REPORT),
    (CURRENT, replace(REPORT, operation_id="another")),
    (CURRENT, replace(REPORT, generation=3)),
    (CURRENT, replace(REPORT, generation=5)),
    (replace(CURRENT, status="succeeded"), REPORT),
    (replace(CURRENT, status="failed"), replace(REPORT, status="succeeded", progress=100)),
    (replace(CURRENT, status="rolled_back"), replace(REPORT, status="rolled_back", progress=100)),
    (CURRENT, replace(REPORT, image=None)),
    (CURRENT, replace(REPORT, image="another@pinned")),
    (CURRENT, replace(REPORT, progress=74)),
    (replace(CURRENT, action="reconnect"), REPORT),
])
def test_unmatched_stale_terminal_or_regressing_reports_do_not_write(current, report):
    async def run():
        store = create_autospec(OperationReports, instance=True)
        store.lock_and_read.return_value = current
        assert not await accept_report(store, report)
        assert store.mock_calls == [call.lock_and_read("node")]

    asyncio.run(run())


@pytest.mark.parametrize(("current", "report"), [
    (CURRENT, REPORT),  # A repeated active status at the same progress refreshes the receipt, as before.
    (CURRENT, replace(REPORT, generation=0)),
    (CURRENT, replace(REPORT, progress=76)),
    (CURRENT, replace(REPORT, status="rolled_back", phase="completed", progress=60, error_code="wss_ready_timeout")),
    (CURRENT, replace(REPORT, status="failed", phase="interrupted", progress=60, error_code="replacement_failed")),
    (replace(CURRENT, action="reconnect", image=None), replace(REPORT, image=None, phase="reconnecting")),
    (replace(CURRENT, action="reconnect", image=None),
     replace(REPORT, image=None, status="succeeded", phase="completed", progress=100)),
])
def test_matching_report_only_writes_after_the_current_operation_lock(current, report):
    async def run():
        store = create_autospec(OperationReports, instance=True)
        store.lock_and_read.return_value = current
        assert await accept_report(store, report)
        assert store.mock_calls == [call.lock_and_read("node"), call.write_and_commit(report)]

    asyncio.run(run())
