from unittest.mock import AsyncMock, Mock
from uuid import UUID, uuid4

import pytest

from app.subscription.application.public_batch import (
    SelectionNotFound,
    SubscriptionBatchAction as Action,
    VisibleAccount,
    run_batch,
)


def port_for(*accounts, unrestricted=False):
    port = Mock()
    port.visible = AsyncMock(return_value=list(accounts))
    port.authorize_core = AsyncMock(return_value=unrestricted)
    port.apply = AsyncMock(return_value=[r.uuid for r in accounts])
    return port


@pytest.mark.asyncio
@pytest.mark.parametrize(("action", "permission", "needs_core"), [
    (Action.disable, "update", True), (Action.enable, "update", True),
    (Action.reset_usage, "reset_usage", True), (Action.delete, "delete", False),
    (Action.reissue, "revoke_sub", False),
])
async def test_batch_selects_by_permission_and_only_gates_policy_mutations(action, permission, needs_core):
    rows = [VisibleAccount(UUID(int=2), True, True), VisibleAccount(UUID(int=1), False, False)]
    ids = {row.uuid for row in rows}
    port = port_for(*rows)
    port.apply.return_value += [UUID(int=3)]
    result = await run_batch(port, action, ids)
    assert result == [UUID(int=1), UUID(int=2)]
    port.authorize.assert_called_once_with(permission)
    port.visible.assert_awaited_once_with(ids, permission)
    assert port.authorize_core.await_count == int(needs_core)
    port.apply.assert_awaited_once_with(action, ids, core_policy=needs_core)


@pytest.mark.asyncio
async def test_incomplete_or_foreign_managed_selection_never_mutates():
    managed = VisibleAccount(uuid4(), True, False)
    port = port_for(managed)
    with pytest.raises(SelectionNotFound):
        await run_batch(port, Action.disable, {uuid4(), managed.uuid})
    port.authorize_core.assert_not_awaited()
    port.apply.assert_not_awaited()
    with pytest.raises(SelectionNotFound):
        await run_batch(port, Action.disable, {managed.uuid})
    port.authorize_core.assert_awaited_once()
    port.apply.assert_not_awaited()
    port.authorize_core.return_value = True
    assert await run_batch(port, Action.disable, {managed.uuid}) == [managed.uuid]


@pytest.mark.asyncio
async def test_batch_permission_precedes_lookup_and_unchanged_rows_absent_from_result():
    row = VisibleAccount(uuid4(), False, True)
    ids = {row.uuid}
    port = port_for(row)
    port.authorize.side_effect = PermissionError
    with pytest.raises(PermissionError):
        await run_batch(port, Action.enable, ids)
    port.visible.assert_not_awaited()
    port.apply.assert_not_awaited()
    port.authorize.side_effect = None
    port.apply.return_value = []
    assert await run_batch(port, Action.enable, ids) == []
    port.authorize_core.assert_not_awaited()
