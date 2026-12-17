from unittest.mock import AsyncMock, call

import pytest

from app.subscription.application.scheduled_review import apply_scheduled_review
from app.subscription.ports.scheduled_review import ScheduledReviewEffects


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["expired", "limited", "active"])
async def test_scheduled_status_review_does_not_activate_a_commercial_plan(status):
    effects = AsyncMock(spec=ScheduledReviewEffects)
    rows = ["first", "second"]
    applied = ["second"] if status != "active" else rows
    effects.persist.return_value = applied
    expected = [call.persist(rows, status)] if status != "active" else []
    expected += [call.sync(applied), *(call.notify(row, status) for row in applied)]

    await apply_scheduled_review(rows, status, effects)

    assert effects.mock_calls == expected


@pytest.mark.asyncio
async def test_failed_scheduled_status_write_neither_syncs_nor_notifies():
    effects = AsyncMock(spec=ScheduledReviewEffects)
    effects.persist.side_effect = RuntimeError("fixture status write failed")

    with pytest.raises(RuntimeError, match="fixture status write failed"):
        await apply_scheduled_review(["subject"], "expired", effects)

    effects.persist.assert_awaited_once_with(["subject"], "expired")
    effects.sync.assert_not_called()
    effects.notify.assert_not_called()


@pytest.mark.asyncio
async def test_empty_scheduled_status_review_has_no_side_effects():
    effects = AsyncMock(spec=ScheduledReviewEffects)

    await apply_scheduled_review([], "limited", effects)

    assert effects.mock_calls == []
