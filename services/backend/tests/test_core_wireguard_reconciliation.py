from unittest.mock import Mock, call
from uuid import uuid4

import pytest

from app.core_wireguard_deployment import adapters as wireguard_adapter
from app.core_wireguard_deployment.application import WireGuardPeerReconciliation
from app.core_wireguard_deployment.ports import ChangedWireGuardSubscriptions, WireGuardPeerChanges


@pytest.mark.asyncio
@pytest.mark.parametrize("has_changes", [True, False])
async def test_peer_reconciliation_commits_before_refreshing_only_changed_ids(has_changes):
    peers = Mock(spec=WireGuardPeerChanges)
    runtime = Mock(spec=ChangedWireGuardSubscriptions)
    trace = Mock()
    trace.attach_mock(peers, "peers")
    trace.attach_mock(runtime, "runtime")
    changed_ids = [uuid4(), uuid4()] if has_changes else []
    peers.reconcile_changed_ids.return_value = changed_ids

    await WireGuardPeerReconciliation(peers, runtime).execute()

    expected = [call.peers.reconcile_changed_ids(), call.peers.commit()]
    if has_changes:
        expected.append(call.runtime.refresh(changed_ids))
    assert trace.mock_calls == expected


@pytest.mark.asyncio
@pytest.mark.parametrize("failure_point", ["reconcile_changed_ids", "commit"])
async def test_peer_reconciliation_never_refreshes_after_storage_failure(failure_point):
    peers = Mock(spec=WireGuardPeerChanges)
    runtime = Mock(spec=ChangedWireGuardSubscriptions)
    peers.reconcile_changed_ids.return_value = [uuid4()]
    getattr(peers, failure_point).side_effect = RuntimeError(failure_point)

    with pytest.raises(RuntimeError, match=failure_point):
        await WireGuardPeerReconciliation(peers, runtime).execute()

    runtime.refresh.assert_not_awaited()


@pytest.mark.asyncio
async def test_sql_reconciliation_keeps_changed_ids_and_loads_admin_roles_before_runtime(monkeypatch):
    db = Mock(spec=WireGuardPeerChanges)
    trace = []
    ids = [uuid4(), uuid4()]
    subscriptions = [object(), object()]

    async def reconcile(session):
        assert session is db
        trace.append("reconcile")
        return ids

    async def commit():
        trace.append("commit")

    async def load(session, changed_ids, *, load_admin_role):
        assert session is db
        assert changed_ids == ids
        assert load_admin_role is True
        trace.append("read")
        return subscriptions

    async def refresh(users):
        assert users is subscriptions
        trace.append("refresh")

    db.commit.side_effect = commit
    monkeypatch.setattr(wireguard_adapter, "reconcile_wireguard_subnets", reconcile)
    monkeypatch.setattr(wireguard_adapter, "get_subscriptions_by_uuid_batch", load)
    monkeypatch.setattr(wireguard_adapter, "sync_subscriptions", refresh)

    await wireguard_adapter.reconcile_wireguard_core_change(db)

    assert trace == ["reconcile", "commit", "read", "refresh"]
