"""The scoped reset makes a durable request only for a changed admission."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from sqlalchemy import func, select, update

from app.db.crud import subscription as crud
from app.db.models import Subscription, SubscriptionStatus, SubscriptionTrafficResetOperation
from app.db.subscription_reconcile import subscription_reconcile_state
from app.routers import subscriptions
from app.routers.node_registry import ManagedInboundInput, enable_managed_xray_inbound
from app.subscription.adapters import recorded_usage_reset
from app.subscription.adapters.management import SubscriptionManagementOperation
from app.subscription.adapters.reconcile_intents import SqlReconcileIntents
from app.subscription.application.reconcile_intents import process_reconcile_intents
from app.xray_admission_projection.adapters import inject_managed_subscriptions
from tests.test_node_managed_subscription_wss import config, setup_db


@pytest.mark.asyncio
async def test_keyed_reset_stages_only_actual_xray_admission_and_replays_its_receipt(tmp_path, monkeypatch):
    engine, sessions, _, node, activation, suspended = await setup_db(tmp_path)
    owner = SimpleNamespace(id=1, is_owner=True, username="fixture-admin")
    receipt = uuid4()
    monitor = subscription_reconcile_state
    nudge = AsyncMock()
    monkeypatch.setattr(recorded_usage_reset, "nudge_subscription_reconcile", nudge)
    monkeypatch.setattr(recorded_usage_reset.notification, "reset_subscription_data_usage", AsyncMock())
    monkeypatch.setattr(recorded_usage_reset.notification, "subscription_status_change", AsyncMock())

    async def summary(row):
        return SimpleNamespace(status=row.status, used_traffic=row.used_traffic)

    async def project(_op, row):
        return await summary(row)

    monkeypatch.setattr(subscriptions, "_summary", summary)
    monkeypatch.setattr(SubscriptionManagementOperation, "validate_subscription", project)

    async def reset(subject, key):
        async with sessions() as db:
            return await subscriptions.apply_subscription_traffic_reset(subject, key, db, owner)

    def clients(blob):
        return [row["email"] for row in blob["inbounds"][0]["settings"]["clients"]]

    try:
        async with sessions() as db:
            await enable_managed_xray_inbound(
                node, "allow-vless", ManagedInboundInput(expected_generation=1), db=db, _=object(),
            )
            await db.execute(update(Subscription).where(Subscription.uuid.in_((activation, suspended))).values(
                status=SubscriptionStatus.limited, used_traffic=150, data_limit=100,
            ))
            await db.execute(update(Subscription).where(Subscription.uuid == suspended).values(entitlement="suspended"))
            await db.commit()
            assert clients(await inject_managed_subscriptions(db, str(node), config())) == []

        with monkeypatch.context() as failed:
            failed.setattr(crud, "mark_reconcile_intent", AsyncMock(side_effect=RuntimeError("fixture storage failure")))
            with pytest.raises(RuntimeError, match="fixture storage failure"):
                await reset(activation, receipt)

        async with sessions() as db:
            assert (await db.get(Subscription, activation)).used_traffic == 150
            assert await db.scalar(select(func.count()).select_from(SubscriptionTrafficResetOperation)) == 0
            assert await db.scalar(select(monitor.c.requested_revision)) is None
        nudge.assert_not_awaited()

        assert (await reset(suspended, uuid4())).used_traffic == 0
        async with sessions() as db:
            assert await db.scalar(select(monitor.c.requested_revision)) is None
            assert clients(await inject_managed_subscriptions(db, str(node), config())) == []

        changed = await reset(activation, receipt)
        assert changed.used_traffic == 0 and changed.status == SubscriptionStatus.active
        async with sessions() as db:
            assert (await db.execute(select(monitor.c.requested_revision, monitor.c.completed_revision))).one() == (1, 0)
            await db.execute(update(Subscription).where(Subscription.uuid == activation).values(used_traffic=40))
            await db.commit()

        assert (await reset(activation, receipt)).used_traffic == 40
        async with sessions() as db:
            assert await db.scalar(select(monitor.c.requested_revision)) == 1
        async with sessions() as db:
            assert await process_reconcile_intents(SqlReconcileIntents(db), datetime.now(UTC)) == 1
        async with sessions() as db:
            assert clients(await inject_managed_subscriptions(db, str(node), config())) == [str(activation)]

        async with sessions() as db:
            assert (await subscriptions.reset_subscription_traffic(activation, db, owner)).used_traffic == 0
        async with sessions() as db:
            assert await db.scalar(select(monitor.c.requested_revision)) == 1
            assert await db.scalar(select(func.count()).select_from(SubscriptionTrafficResetOperation)) == 2
    finally:
        await engine.dispose()
