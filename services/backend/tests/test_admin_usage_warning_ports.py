from unittest.mock import AsyncMock, Mock, call

import pytest

from app.notification_delivery.application import send_admin_usage_warnings
from app.notification_delivery.domain import AdminUsageCandidate
from app.notification_delivery.ports import AdminUsageWarnings


@pytest.mark.asyncio
async def test_admin_warnings_lock_then_record_only_successful_new_warning_calls():
    warnings = Mock(spec=AdminUsageWarnings)
    first, second = 17, 18
    failures = RuntimeError("fixture notification failed")
    warnings.find_due.return_value = [
        AdminUsageCandidate(1, 200, None), AdminUsageCandidate(2, 200, 0), AdminUsageCandidate(3, 200, -1),
        AdminUsageCandidate(5, 800, 1000), AdminUsageCandidate(first, 850, 1000), AdminUsageCandidate(second, 898, 1000),
    ]
    warnings.lock_and_find_recorded.return_value = {5}
    trace = Mock()
    trace.attach_mock(warnings, "warning")
    bad = AsyncMock(side_effect=failures)
    trace.attach_mock(bad, "bad")
    good = AsyncMock()
    trace.attach_mock(good, "good")
    warnings.prepare.side_effect = (bad, good)

    await send_admin_usage_warnings([80], warnings)

    assert trace.mock_calls == [
        call.warning.find_due(80),
        call.warning.lock_and_find_recorded([5, first, second], 80),
        call.warning.prepare(first, 85, 80),
        call.bad(),
        call.warning.send_failed(first, failures),
        call.warning.prepare(second, 89, 80),
        call.good(),
        call.warning.record([second], 80),
    ]


@pytest.mark.asyncio
async def test_admin_warning_projection_error_keeps_preexisting_abort_semantics():
    warnings = Mock(spec=AdminUsageWarnings)
    warnings.find_due.return_value = [AdminUsageCandidate(11, 900, 1000)]
    warnings.lock_and_find_recorded.return_value = set()
    warnings.prepare.side_effect = ValueError("fixture projection malformed")

    with pytest.raises(ValueError, match="fixture projection malformed"):
        await send_admin_usage_warnings([70, 80], warnings)

    warnings.find_due.assert_awaited_once_with(70)
    warnings.record.assert_not_called()
    warnings.send_failed.assert_not_called()
