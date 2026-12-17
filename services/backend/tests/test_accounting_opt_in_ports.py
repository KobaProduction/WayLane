from unittest.mock import AsyncMock, call

import pytest

from app.settings_management.application import set_accounting_opt_in
from app.settings_management.ports import AccountingOptInStore


@pytest.mark.asyncio
@pytest.mark.parametrize(("current", "new", "invalidate"), [
    (True, False, True), (False, True, True), (True, True, False), (False, False, False),
])
async def test_accounting_transition_orders_lock_baseline_and_atomic_flag_save(current, new, invalidate):
    store = AsyncMock(spec=AccountingOptInStore)
    store.lock_enabled.return_value = current

    assert await set_accounting_opt_in(new, store) is new

    expected = [call.lock_enabled()]
    if invalidate:
        expected.append(call.clear_runtime_baselines())
    assert store.mock_calls == [*expected, call.stage_enabled(new), call.commit()]


@pytest.mark.asyncio
async def test_uninitialized_settings_never_reset_runtime_cursor_or_commit():
    store = AsyncMock(spec=AccountingOptInStore)
    store.lock_enabled.return_value = None

    assert await set_accounting_opt_in(True, store) is None

    assert store.mock_calls == [call.lock_enabled()]


@pytest.mark.asyncio
async def test_failed_runtime_baseline_reset_never_stages_or_commits_flag():
    store = AsyncMock(spec=AccountingOptInStore)
    store.lock_enabled.return_value = True
    store.clear_runtime_baselines.side_effect = RuntimeError("fixture cursor update failed")

    with pytest.raises(RuntimeError, match="fixture cursor update failed"):
        await set_accounting_opt_in(False, store)

    assert store.mock_calls == [call.lock_enabled(), call.clear_runtime_baselines()]
