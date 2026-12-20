"""Standalone access follows administrator settings in every environment."""
import asyncio
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.db.models import SubscriptionStatus
from app.operator_context.adapters import BaseOperation, OperatorType
from app.routers.node_registry import ManagedInboundInput, enable_managed_xray_inbound
from app.subscription.adapters.delivery_runtime import node_payload_signature
from app.subscription.domain.entitlement import entitlement_allows_access
from tests.test_node_managed_subscription_wss import setup_db


def test_payment_is_opt_in():
    assert entitlement_allows_access("active", payment_required=True)
    assert entitlement_allows_access("payment_required")
    assert not entitlement_allows_access("payment_required", payment_required=True)
    for disabled in ("suspended", "cancelled", "expired", "unexpected"):
        assert not entitlement_allows_access(disabled)


@pytest.mark.parametrize("status,expired,limited,allowed", [
    (SubscriptionStatus.active, False, False, True),
    (SubscriptionStatus.on_hold, False, False, True),
    (SubscriptionStatus.disabled, False, False, False),
    (SubscriptionStatus.active, True, False, False),
    (SubscriptionStatus.active, False, True, False),
])
def test_standalone_link_still_enforces_technical_policy(monkeypatch, status, expired, limited, allowed):
    uid = uuid4()

    async def lookup_token(_db, _token):
        return SimpleNamespace(uuid=uid, entitlement="payment_required", entitlement_revision=0, policy_revision=0)

    async def lookup_subscription(_db, _uid, **_kwargs):
        return SimpleNamespace(uuid=uid, status=status, is_expired=expired, is_limited=limited, payment_required=False)

    monkeypatch.setattr("app.operator_context.adapters.subscription_from_token", lookup_token)
    monkeypatch.setattr("app.operator_context.adapters.get_subscription_by_uuid", lookup_subscription)

    async def exercise():
        return await BaseOperation(OperatorType.API).get_validated_sub(None, "synthetic-valid-token")

    if allowed:
        assert asyncio.run(exercise()).status == status
    else:
        with pytest.raises(HTTPException) as error:
            asyncio.run(exercise())
        assert error.value.status_code == 403


def test_unpaid_client_is_injected_only_for_standalone(tmp_path):
    async def run():
        engine, factory, agent, uid, paid, unpaid = await setup_db(tmp_path, unpaid_revision=0)
        try:
            async with factory() as db:
                await enable_managed_xray_inbound(uid, "allow-vless", ManagedInboundInput(expected_generation=1), db=db, _=object())

                async def client_uuids():
                    from app.routers.node_registry import agent_xray_desired
                    result = await agent_xray_desired(uid, x_node_secret=agent["node_token"], db=db)
                    return {client["email"] for client in result["config"]["inbounds"][0]["settings"]["clients"]}

                assert await client_uuids() == {str(paid), str(unpaid)}

                from app.db.models import Subscription
                subscription = await db.get(Subscription, unpaid)
                assert subscription.entitlement == "payment_required"  # Never rewrite billing state
                signature = await node_payload_signature(subscription)
                assert signature[0] == str(unpaid)
                assert signature[1] != b"{}"
                subscription.entitlement_revision = 1
                await db.flush()
                assert await client_uuids() == {str(paid)}
                assert (await node_payload_signature(subscription))[1] == b"{}"
                assert not entitlement_allows_access(
                    "payment_required", entitlement_revision=1
                )
                subscription.entitlement_revision = 0
                subscription.policy_revision = 1
                await db.flush()
                assert await client_uuids() == {str(paid)}
                assert (await node_payload_signature(subscription))[1] == b"{}"
                assert not entitlement_allows_access(
                    "payment_required", policy_revision=1
                )
        finally:
            await engine.dispose()

    asyncio.run(run())


def test_standalone_blazecore_grants_obey_commercial_revision(tmp_path):
    from datetime import UTC, datetime

    from sqlalchemy import insert, select, update

    from app.blazecore_usage.adapters import build_blaze_grants
    from app.db.models import Group, Subscription, node_agent_blazecore_groups

    async def exercise():
        engine, factory, _agent, node_uuid, paid, unpaid = await setup_db(tmp_path, unpaid_revision=0)
        try:
            async with factory() as db:
                group_id = await db.scalar(select(Group.id).where(Group.name == "paid-group"))
                await db.execute(insert(node_agent_blazecore_groups).values(
                    node_uuid=str(node_uuid), group_id=group_id, generation=1))
                await db.commit()
                async def subjects():
                    grants = await build_blaze_grants(db, str(node_uuid), 1, datetime.now(UTC))
                    return {grant["subscription_uuid"] for grant in grants}

                assert await subjects() == {str(paid), str(unpaid)}
                await db.execute(update(Subscription).where(Subscription.uuid == unpaid).values(
                    entitlement_revision=1))
                await db.commit()
                assert await subjects() == {str(paid)}
                await db.execute(update(Subscription).where(Subscription.uuid == unpaid).values(
                    entitlement_revision=0, policy_revision=1))
                await db.commit()
                assert await subjects() == {str(paid)}
        finally:
            await engine.dispose()

    asyncio.run(exercise())
