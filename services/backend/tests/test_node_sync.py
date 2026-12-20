import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.db.models import Group, ProxyInbound, Subscription, SubscriptionStatus
from app.models.proxy import ProxyTable
from app.models.subscription_models import SubscriptionModify
from app.notification_delivery.adapters import events as notification
from app.subscription.adapters import management as subscription_operation, modify_account as modify_adapter


@pytest.mark.asyncio
async def test_unpaid_subscription_status_change_does_not_enable_node_delivery(monkeypatch):
    """A payment_required credential has no inbounds even when technically active."""
    unpaid = _user(entitlement="payment_required")
    unpaid.payment_required = True
    assert await _apply(monkeypatch, unpaid, lambda s: setattr(s, "status", SubscriptionStatus.disabled)) == 0


def _inbound(tag):
    return ProxyInbound(tag=tag)


def _user(
    status=SubscriptionStatus.active,
    vless_id="11111111-1111-4111-8111-111111111111",
    inbounds=("in-a",),
    entitlement="active",
):
    groups = [Group(name="g", inbounds=[_inbound(tag) for tag in inbounds], is_disabled=False)] if inbounds else []
    user = Subscription(
        uuid=uuid4(),
        status=status,
        entitlement=entitlement,
        proxy_settings=ProxyTable(vless={"id": vless_id}).dict(no_obj=True),
    )
    user.groups = groups
    return user


async def _apply(monkeypatch, db_user, mutate, *, core_policy=False):
    operation = subscription_operation.SubscriptionManagementOperation.__new__(
        subscription_operation.SubscriptionManagementOperation
    )
    intent = AsyncMock()
    synced = AsyncMock(side_effect=lambda: intent.assert_awaited_once())
    monkeypatch.setattr(modify_adapter, "commit_with_reconcile_intent", intent)
    monkeypatch.setattr(modify_adapter, "nudge_subscription_reconcile", synced)
    monkeypatch.setattr(modify_adapter, "refresh_and_load_subscription", AsyncMock())
    persistence = SimpleNamespace(commit=AsyncMock())
    monkeypatch.setattr(notification, "modify_subscription", AsyncMock())
    monkeypatch.setattr(notification, "subscription_status_change", AsyncMock())

    async def crud(db, user, modified, *, groups=None, commit=True):
        assert not commit  # State cannot be committed before recording the durable intent.
        mutate(user)
        return user

    monkeypatch.setattr(subscription_operation, "crud_modify_user", crud)
    monkeypatch.setattr(
        operation,
        "validate_subscription",
        AsyncMock(
            side_effect=lambda user, include_subscription_url=True: SimpleNamespace(status=user.status, uuid=user.uuid)
        ),
        raising=False,
    )
    before = await subscription_operation.node_payload_signature(db_user)
    await operation._apply_modified_subscription(
        persistence,
        db_user,
        SubscriptionModify(),
        SimpleNamespace(username="admin"),
        before=before,
        core_policy=core_policy,
    )
    await asyncio.sleep(0)
    assert intent.await_count == int(core_policy or bool(synced.await_count))
    assert persistence.commit.await_count == 1 - intent.await_count
    return synced.await_count


@pytest.mark.asyncio
async def test_modification_without_node_payload_change_does_not_fan_out(monkeypatch):
    def only_metadata(user):
        user.note = "bot bookkeeping"
        user.data_limit = 123
        # the same inbound set in another order must not look like a change
        user.groups[0].inbounds.reverse()

    assert await _apply(monkeypatch, _user(inbounds=("in-a", "in-b")), only_metadata) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "mutate",
    [
        lambda user: user.__dict__.update(
            proxy_settings=ProxyTable(vless={"id": "22222222-2222-4222-8222-222222222222"}).dict(no_obj=True)
        ),
        lambda user: user.__dict__.update(
            status=SubscriptionStatus.disabled
        ),  # explicit or implicit (expire/limit) status flip
        lambda user: user.__dict__["groups"][0].__dict__["inbounds"].append(_inbound("in-new")),
        lambda user: user.__dict__.update(groups=[]),
    ],
    ids=["credentials", "status", "group-inbounds", "groups-removed"],
)
async def test_modification_changing_the_node_payload_still_fans_out(monkeypatch, mutate):
    assert await _apply(monkeypatch, _user(), mutate) == 1


@pytest.mark.asyncio
async def test_reactivation_after_implicit_expiry_fans_out(monkeypatch):
    assert (
        await _apply(
            monkeypatch,
            _user(status=SubscriptionStatus.expired),
            lambda user: user.__dict__.update(status=SubscriptionStatus.active),
        )
        == 1
    )


@pytest.mark.asyncio
async def test_subscription_group_projection_order_is_idempotent_but_membership_change_syncs(monkeypatch):
    """Node delivery should distinguish meaningful group policy from ordering-only changes."""
    group_a = Group(name="a", inbounds=[_inbound("in-a")], is_disabled=False)
    group_b = Group(name="b", inbounds=[_inbound("in-b")], is_disabled=False)
    group_c = Group(name="c", inbounds=[_inbound("in-c")], is_disabled=False)
    user = Subscription(
        uuid=uuid4(),
        status=SubscriptionStatus.active,
        entitlement="active",
        proxy_settings=ProxyTable(vless={"id": "11111111-1111-4111-8111-111111111111"}).dict(no_obj=True),
    )
    user.groups = [group_a, group_b]
    # Same membership, different order in the request body: no node payload change.
    assert await _apply(monkeypatch, user, lambda u: setattr(u, "groups", [group_b, group_a])) == 0
    # Membership actually changes: nodes must receive the update.
    assert await _apply(monkeypatch, user, lambda u: setattr(u, "groups", [group_a, group_c])) == 1



@pytest.mark.asyncio
async def test_core_policy_change_does_not_dispatch_twice(monkeypatch):
    """The Core PUT /policy handler dispatches its own projection after revision commit."""
    user = _user()
    user.policy_revision = 1

    def change_payload(row):
        row.groups[0].inbounds.append(_inbound("in-core"))

    assert await _apply(monkeypatch, user, change_payload, core_policy=True) == 0
