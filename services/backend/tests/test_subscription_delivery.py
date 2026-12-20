"""No bridge Protobuf/NATS delivery remains in subscription admission."""
import asyncio
from secrets import token_hex

from sqlalchemy import select

from app import settings as panel_settings
from app.credential_material.adapters import signing_key
from app.db.models import JWT, Settings, Subscription, node_agent_xray_desired
from app.routers.node_registry import (
    ManagedInboundInput,
    XrayReport,
    agent_xray_report,
    enable_managed_xray_inbound,
)
from app.subscription.adapters import delivery_runtime as subscription_delivery
from tests.test_node_managed_subscription_wss import setup_db


async def _clear_fixture_caches():
    for reader in (
        panel_settings.hwid_settings, panel_settings.subscription_settings, panel_settings.notification_enable,
        panel_settings.webhook_settings, panel_settings.general_settings, signing_key.get_secret_key,
    ):
        cache = getattr(reader, "cache", None)
        if cache is not None:
            await cache.clear()


async def _bind_seeded_settings(factory, monkeypatch):
    async with factory() as db:
        db.add(Settings(
            webhook={"enable": False, "timeout": 1, "recurrent": 1}, notification_enable={},
            subscription={"rules": [], "url_prefix": "http://127.0.0.1"}, hwid={}, general={},
        ))
        db.add(JWT(secret_key=token_hex(32)))
        await db.commit()
    monkeypatch.setattr(panel_settings, "GetDB", factory)
    monkeypatch.setattr(signing_key, "GetDB", factory)
    await _clear_fixture_caches()


def test_commercial_signature_and_reconcile_without_node_rpc(tmp_path, monkeypatch):
    async def run():
        engine, factory, agent, uid, paid_uuid, _ = await setup_db(tmp_path)
        try:
            async with factory() as db:
                await enable_managed_xray_inbound(
                    uid, "allow-vless", ManagedInboundInput(expected_generation=1), db=db, _=object()
                )
                await agent_xray_report(
                    XrayReport(node_uuid=uid, generation=2, status="running"),
                    x_node_secret=agent["node_token"], db=db,
                )

            class DB:
                async def __aenter__(self):
                    self.session = factory()
                    return self.session

                async def __aexit__(self, *args):
                    await self.session.close()

            monkeypatch.setattr(subscription_delivery, "GetDB", DB)
            async with factory() as db:
                user = await db.get(Subscription, paid_uuid)
                before = await subscription_delivery.node_payload_signature(user)
                user.entitlement = "payment_required"
                user.entitlement_revision = 1
                await db.commit()
                after = await subscription_delivery.node_payload_signature(user)
                assert after != before
                assert str(paid_uuid) == before[0] == after[0]

            assert await subscription_delivery.reconcile_subscriptions() == 1
            async with factory() as db:
                state = (await db.execute(select(node_agent_xray_desired))).mappings().one()
                assert state["generation"] == 3
                assert state["action"] == "reconfigure"
                assert state["source_core_id"] is None
                assert state["config"]["inbounds"][0]["settings"]["clients"] == []
        finally:
            await engine.dispose()
    asyncio.run(run())


def test_empty_subscription_batch_never_queues_node_generations(tmp_path, monkeypatch):
    async def run():
        engine, factory, _agent, _uid, _paid_uuid, _ = await setup_db(tmp_path)
        try:
            class DB:
                async def __aenter__(self):
                    self.session = factory()
                    return self.session

                async def __aexit__(self, *args):
                    await self.session.close()
            monkeypatch.setattr(subscription_delivery, "GetDB", DB)
            await subscription_delivery.sync_subscriptions([])
            await subscription_delivery.remove_subscriptions([], await_dispatch=True)
            async with factory() as db:
                state = (await db.execute(select(node_agent_xray_desired))).mappings().one()
                assert state["generation"] == 1
        finally:
            await engine.dispose()
    asyncio.run(run())

def test_uuid_http_writes_dispatch_one_generation_after_commit(tmp_path, monkeypatch):
    """Regression: a product write must not schedule both background and awaited delivery."""
    from unittest.mock import AsyncMock
    from uuid import uuid4

    from fastapi import FastAPI
    from google.protobuf.json_format import MessageToDict
    from httpx import ASGITransport, AsyncClient

    from app.db import subscription_reconcile
    from app.db.models import Admin, AdminRole, Group
    from app.models.admin import AdminDetails
    from app.node_binary_transport import adapters as control
    from app.notification_delivery.adapters import events as notification
    from app.routers import subscriptions
    from app.routers.authentication import get_current

    async def run():
        engine, factory, agent, node_uuid, _, _ = await setup_db(tmp_path)

        class DB:
            async def __aenter__(self):
                self.session = factory()
                return self.session

            async def __aexit__(self, *args):
                await self.session.close()

        monkeypatch.setattr(subscription_delivery, "GetDB", DB)
        monkeypatch.setattr(control, "SessionLocal", factory)
        for name in ("create_subscription", "modify_subscription", "subscription_status_change",
                     "remove_subscription"):
            monkeypatch.setattr(notification, name, AsyncMock())

        try:
            await _bind_seeded_settings(factory, monkeypatch)
            async with factory() as db:
                role = AdminRole(name="test-owner", is_owner=True)
                db.add(role)
                await db.flush()
                owner = Admin(username="qa-owner", hashed_password="unused-test", role_id=role.id)
                db.add(owner)
                await db.flush()
                actor = AdminDetails(id=owner.id, username=owner.username,
                                     role={"id": role.id, "is_owner": True})
                actor._custom_api_key_id = 1  # synthetic authenticated Core scope, not a real key
                group_id = await db.scalar(select(Group.id))
                await db.commit()
                await enable_managed_xray_inbound(
                    node_uuid, "allow-vless", ManagedInboundInput(expected_generation=1), db=db, _=object())
                await agent_xray_report(
                    XrayReport(node_uuid=node_uuid, generation=2, status="running"),
                    x_node_secret=agent["node_token"], db=db)

            async def db_dependency():
                async with factory() as db:
                    yield db

            async def actor_dependency():
                return actor

            app = FastAPI()
            app.include_router(subscriptions.router)
            app.dependency_overrides[subscriptions.get_db] = db_dependency
            app.dependency_overrides[get_current] = actor_dependency
            sid = uuid4()
            session = control.AgentBinarySession(str(node_uuid), agent["node_token"])
            await session.receive(control.new_message("hello", str(node_uuid)))
            assert (await session.outgoing.get()).kind == "hello_ack"

            async def assert_generation(expected, *, exists=True, admitted=False):
                # Await any incorrectly scheduled work: a race cannot hide
                # duplicate generations just because HTTP returned first.
                pending = tuple(subscription_delivery._pending_reconciles)
                if pending:
                    await asyncio.gather(*pending)
                async with factory() as db:
                    desired = (await db.execute(select(node_agent_xray_desired))).mappings().one()
                    assert desired["generation"] == expected
                    assert (await db.get(Subscription, sid) is not None) == exists
                await session.push_desired()
                frame = await session.outgoing.get()
                assert frame.kind == "desired" and frame.generation == expected
                payload = MessageToDict(frame.payload, preserving_proto_field_name=True)
                clients = payload["config"]["inbounds"][0]["settings"]["clients"]
                assert any(item["email"] == str(sid) for item in clients) == admitted
                await session.receive(control.new_message(
                    "result", str(node_uuid), generation=expected,
                    core_id=control.CORE_ID, status="running"))
                assert (await session.outgoing.get()).status == "accepted"
                async with factory() as db:
                    state = (await db.execute(select(node_agent_xray_desired))).mappings().one()
                    assert state["applied_generation"] == expected
                    assert state["runtime_status"] == "running"

            async with AsyncClient(
                transport=ASGITransport(app=app, raise_app_exceptions=False), base_url="http://local.test",
            ) as client:
                created = await client.post("/api/subscriptions", json={"uuid": str(sid), "group_ids": [group_id]})
                assert created.status_code == 201, created.text
                assert created.json()["entitlement"] == "payment_required"
                assert created.json()["managed"] is False
                await assert_generation(3, admitted=True)

                active = await client.put(f"/api/subscriptions/{sid}/entitlement",
                                          json={"entitlement": "active", "revision": 1})
                assert active.status_code == 200, active.text
                assert active.json()["managed"] is True
                await assert_generation(4, admitted=True)

                async def credential_state():
                    async with factory() as db:
                        row = await db.get(Subscription, sid)
                        requested = await db.scalar(
                            select(subscription_reconcile.subscription_reconcile_state.c.requested_revision)
                        )
                        return row.access_generation, row.proxy_settings, requested

                previous_credentials = await credential_state()
                with monkeypatch.context() as outage:
                    outage.setattr(
                        subscription_reconcile, "mark_reconcile_intent",
                        AsyncMock(side_effect=RuntimeError("fixture cannot persist intent")),
                    )
                    aborted = await client.post(f"/api/subscriptions/{sid}/reissue")
                assert aborted.status_code == 500
                assert await credential_state() == previous_credentials

                with monkeypatch.context() as outage:
                    outage.setattr(
                        subscription_delivery, "process_reconcile_intents",
                        AsyncMock(side_effect=RuntimeError("fixture worker unavailable")),
                    )
                    reissued = await client.post(f"/api/subscriptions/{sid}/reissue")
                assert reissued.status_code == 200
                rotated_generation, rotated_proxy_settings, requested = await credential_state()
                assert rotated_generation == previous_credentials[0] + 1
                assert rotated_proxy_settings != previous_credentials[1]
                assert requested == previous_credentials[2] + 1
                async with factory() as db:
                    assert await db.scalar(select(node_agent_xray_desired.c.generation)) == 4
                # A new worker consumes the reissue intent without repeating the HTTP credential rotation.
                await subscription_delivery.retry_subscription_reconcile()
                await assert_generation(5, admitted=True)

                policy = {"revision": 1, "enabled": False}
                # Fault after the mutation's commit, before any desired worker acquired the intent.
                with monkeypatch.context() as outage:
                    outage.setattr(
                        subscription_delivery, "process_reconcile_intents",
                        AsyncMock(side_effect=RuntimeError("fixture worker unavailable")),
                    )
                    failed_dispatch = await client.put(f"/api/subscriptions/{sid}/policy", json=policy)
                assert failed_dispatch.status_code == 500
                async with factory() as db:
                    assert (await db.get(Subscription, sid)).status.value == "disabled"
                    assert await db.scalar(select(node_agent_xray_desired.c.generation)) == 5

                # A same-revision retry drains the durable intent exactly once.
                retried = await client.put(f"/api/subscriptions/{sid}/policy", json=policy)
                assert retried.status_code == 200, retried.text
                assert retried.json()["technical_status"] == "disabled"
                await assert_generation(6)

                completed_replay = await client.put(f"/api/subscriptions/{sid}/policy", json=policy)
                assert completed_replay.status_code == 200, completed_replay.text
                async with factory() as db:
                    assert await db.scalar(select(node_agent_xray_desired.c.generation)) == 6

                deleted = await client.delete(f"/api/subscriptions/{sid}")
                assert deleted.status_code == 204, deleted.text
                await assert_generation(7, exists=False)
                missing = await client.delete(f"/api/subscriptions/{sid}")
                assert missing.status_code == 404
                async with factory() as db:
                    assert await db.scalar(select(node_agent_xray_desired.c.generation)) == 7
                    assert await db.scalar(
                        select(subscription_reconcile.subscription_reconcile_state.c.requested_revision)
                    ) == requested + 2
            await session.close()
        finally:
            pending = tuple(subscription_delivery._pending_reconciles)
            if pending:
                await asyncio.gather(*pending)
            await _clear_fixture_caches()
            await engine.dispose()

    asyncio.run(run())


def test_core_owned_writes_intersect_subscription_scopes(tmp_path, monkeypatch):
    """OWN entitlement scope cannot be widened by ALL update/reset grants."""
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    from sqlalchemy import update

    from app.models.admin import AdminDetails
    from app.routers import subscriptions
    from app.routers.authentication import get_current

    async def run():
        engine, factory, _, _, managed_uuid, standalone_uuid = await setup_db(tmp_path, unpaid_revision=0)
        try:
            await _bind_seeded_settings(factory, monkeypatch)
            async with factory() as db:
                await db.execute(update(Subscription).where(Subscription.uuid == managed_uuid).values(
                    entitlement_revision=1, policy_revision=1))
                await db.commit()

            actor = AdminDetails(
                id=42, username="qa-scoped", role={
                    "is_owner": False,
                    "permissions": {"subscriptions": {
                        "read": True, "update": True, "reset_usage": True,
                        "set_entitlement": {"scope": 1},
                    }},
                },
            )
            actor._custom_api_key_id = 1

            async def db_dependency():
                async with factory() as db:
                    yield db

            async def actor_dependency():
                return actor

            app = FastAPI()
            app.include_router(subscriptions.router)
            app.dependency_overrides[subscriptions.get_db] = db_dependency
            app.dependency_overrides[get_current] = actor_dependency
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://local.test") as client:
                listing = await client.get("/api/subscriptions")
                assert listing.status_code == 200
                ownership = {item["uuid"]: item["managed"] for item in listing.json()["items"]}
                assert ownership == {str(managed_uuid): True, str(standalone_uuid): False}
                route = f"/api/subscriptions/{managed_uuid}"
                assert (await client.put(route + "/policy", json={
                    "revision": 2, "enabled": False})).status_code == 404
                assert (await client.put(route + "/entitlement", json={
                    "revision": 2, "entitlement": "suspended"})).status_code == 404
                assert (await client.post(route + "/traffic/reset")).status_code == 404
                assert (await client.post("/api/subscriptions/traffic/reset-all")).status_code == 403
                assert (await client.post("/api/subscriptions/bulk/reset_usage", json={
                    "uuids": [str(managed_uuid)]})).status_code == 404
            async with factory() as db:
                row = await db.get(Subscription, managed_uuid)
                assert row.entitlement == "active"
                assert row.entitlement_revision == row.policy_revision == 1
        finally:
            await _clear_fixture_caches()
            await engine.dispose()

    asyncio.run(run())
