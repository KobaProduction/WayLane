"""Result fences without a wire session, database, or running core."""

import asyncio
from unittest.mock import call, create_autospec

import pytest

from app.node_core_results.application import accept_result
from app.node_core_results.domain import Applied, CoreResult, Current
from app.node_core_results.ports import ResultStore


def test_stale_generation_cannot_write_state_or_event():
    async def run():
        store = create_autospec(ResultStore, instance=True)
        store.current.return_value = Current(3, 1, "deploy")
        report = CoreResult("n", "xray", "xray/default", 2, "running", "")
        assert not await accept_result(store, report)
        assert store.mock_calls == [call.lock(), call.current(report)]

    asyncio.run(run())


def test_result_losing_final_row_compare_does_not_publish_or_commit():
    async def run():
        store = create_autospec(ResultStore, instance=True)
        store.current.return_value = Current(3, 1, "deploy")
        store.write.return_value = False
        report = CoreResult("n", "xray", "xray/default", 3, "running", "")
        assert not await accept_result(store, report)
        assert store.mock_calls == [
            call.lock(), call.current(report), call.write(report, Applied(3, None)), call.rollback(),
        ]

    asyncio.run(run())


def test_mismatched_negotiated_blaze_result_leaves_state_unchanged():
    async def run():
        store = create_autospec(ResultStore, instance=True)
        store.current.return_value = Current(3, 1, "stop")
        report = CoreResult("n", "blazecore", "blazecore/default", 3, "running", "")
        with pytest.raises(ValueError, match="result/action mismatch"):
            await accept_result(store, report)
        assert store.mock_calls == [call.lock(), call.current(report)]

    asyncio.run(run())


@pytest.mark.parametrize(("status", "error", "applied"), [
    ("running", "", 4), ("stopped", "", 4),
    ("requires_restart", "", 3), ("error", "x" * 280, 3),
])
def test_successful_report_keeps_status_write_and_event_atomic(status, error, applied):
    async def run():
        store = create_autospec(ResultStore, instance=True)
        store.current.return_value = Current(4, 3, "reconfigure")
        store.write.return_value = True
        report = CoreResult("n", "xray", "xray/default", 4, status, error)
        assert await accept_result(store, report)
        assert store.mock_calls == [
            call.lock(), call.current(report), call.write(report, Applied(applied, error[:240] or None)),
            call.publish_event(report, "reconfigure"), call.commit(),
        ]

    asyncio.run(run())
