from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import UUID

import pytest

from app.subscription.application.entitlement import update_entitlement
from app.subscription.application.usage_reset import TrafficScopeHidden, reset_recorded_usage, reset_scoped_usage
from app.subscription.domain.entitlement import EntitlementConflict, EntitlementRevision

RECEIPT = UUID(int=1)


@pytest.mark.asyncio
@pytest.mark.parametrize(("requested", "expected"), [
    (EntitlementRevision(2, "active"), ["lock_and_read"]),
    (EntitlementRevision(3, "suspended"), ["lock_and_read"]),
    (EntitlementRevision(3, "active"), ["lock_and_read", "reassert", "project"]),
    (EntitlementRevision(4, "active"), ["lock_and_read", "commit", "reassert", "project"]),
    (EntitlementRevision(4, "suspended"), ["lock_and_read", "commit", "reassert", "project"]),
])
async def test_entitlement_revision_and_reassertion(requested, expected):
    port = AsyncMock()
    port.lock_and_read.return_value = EntitlementRevision(3, "active")
    if len(expected) == 1:
        with pytest.raises(EntitlementConflict):
            await update_entitlement(port, requested)
    else:
        assert await update_entitlement(port, requested) is port.project.return_value
    assert [call[0] for call in port.mock_calls] == expected


@pytest.mark.asyncio
async def test_entitlement_commit_failure_cannot_dispatch():
    port = AsyncMock()
    port.lock_and_read.return_value = EntitlementRevision(3, "active")
    port.commit.side_effect = ValueError("aborted")
    with pytest.raises(ValueError, match="aborted"):
        await update_entitlement(port, EntitlementRevision(4, "suspended"))
    port.reassert.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(("operation", "owned", "peer", "prefix"), [
    (None, True, False, ["scoped_owner"]),
    (RECEIPT, True, False, ["serialize_sqlite", "scoped_owner"]),
    (RECEIPT, False, True, ["serialize_sqlite", "scoped_owner", "has_peer_scope"]),
    (RECEIPT, False, False, ["serialize_sqlite", "scoped_owner", "has_peer_scope"]),
])
async def test_scoped_reset_matches_receipt_lock_and_hides_nonowned_subscriptions(operation, owned, peer, prefix):
    port = Mock()
    port.serialize_sqlite = AsyncMock()
    port.scoped_owner = AsyncMock(return_value=owned)
    port.has_peer_scope.return_value = peer
    port.apply = AsyncMock()
    port.refresh_projection = AsyncMock()
    expected = prefix
    if not owned and not peer:
        with pytest.raises(TrafficScopeHidden):
            await reset_scoped_usage(port, operation)
    else:
        assert await reset_scoped_usage(port, operation) is port.refresh_projection.return_value
        port.apply.assert_awaited_once_with(operation)
        expected = [*prefix, "apply", "refresh_projection"]
    port.scoped_owner.assert_awaited_once_with(lock=operation is not None)
    assert [call[0] for call in port.mock_calls] == expected


@pytest.mark.asyncio
@pytest.mark.parametrize(("applied", "emit"), [(True, True), (True, False), (False, True)])
async def test_receipt_replay_reconciles_every_time_but_only_applied_reset_notifies(applied, emit):
    port = Mock()
    port.status.return_value = "limited"
    port.store = AsyncMock(return_value=applied)
    port.reconcile = AsyncMock(return_value=SimpleNamespace(status="active"))
    view = await reset_recorded_usage(port, RECEIPT, core_policy=True, emit_status_change=emit)
    assert [call[0] for call in port.mock_calls] == [
        "require_authority", "status", "store", "reconcile", *(["notify"] if applied else []),
    ]
    port.require_authority.assert_called_once_with(core_policy=True)
    port.store.assert_awaited_once_with(RECEIPT)
    if applied:
        port.notify.assert_called_once_with(view, status_changed=emit)
