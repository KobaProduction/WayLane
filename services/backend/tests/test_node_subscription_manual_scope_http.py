"""Disposable ASGI/SQLite acceptance for narrow manual Xray subscription synchronization."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base, get_db, subscription_admission
from app.db.models import (
    Admin,
    CoreConfig,
    Group,
    ProxyInbound,
    Subscription,
    SubscriptionStatus,
    node_agent_blazecore_desired as blaze_desired,
    node_agent_registrations as registrations,
    node_agent_xray_desired as xray_desired,
    node_agent_xray_managed_inbounds as bindings,
)
from app.db.subscription_reconcile import (
    subscription_reconcile_deferred as deferred,
    subscription_reconcile_state as sweep,
)
from app.models.admin import AdminDetails
from app.routers.authentication import get_current
from app.routers.node_registry import node_registry_router
from app.xray_admission_projection.adapters import inject_managed_subscriptions

CAPABILITY = "xray.managed-subscription-sync.v1"
GENERATION = 7
MANUAL_CLIENT = {"id": "d91ed69e-9f85-4da5-8e92-c2815aa443bd", "email": "hand-managed-fixture"}
pytestmark = pytest.mark.asyncio


@dataclass(frozen=True)
class Scenario:
    target: str
    other: str
    old: str
    profile: int
    sibling_profile: int
    owner: int
    eligible: UUID
    core_managed: UUID

    def request(self, **overrides) -> dict:
        return {"expected_generation": GENERATION, "expected_source_core_id": self.profile, "confirmed": True} | overrides


def inbound(tag: str, port: int, clients: list[dict]) -> dict:
    return {"tag": tag, "listen": "127.0.0.1", "port": port, "protocol": "vless", "settings": {"clients": clients}}


def configuration(tag: str) -> dict:
    return {
        "inbounds": [inbound(tag, 28443, []), inbound("manual-inbound", 28444, [MANUAL_CLIENT.copy()])],
        "outbounds": [{"tag": "direct", "protocol": "freedom"}],
        "routing": {"rules": []},
    }


def subscription(admin: Admin, group: Group, **fields) -> Subscription:
    record = Subscription(
        admin_id=admin.id, entitlement=fields.pop("entitlement", "active"),
        proxy_settings={"vless": {"id": str(uuid4())}}, **fields,
    )
    record.groups = [group]
    return record


async def seed_subjects(db, now: datetime) -> tuple[int, UUID, UUID]:
    own = Admin(username="qa-sync-owner", hashed_password="unused")
    other = Admin(username="qa-sync-other", hashed_password="unused")
    managed = Group(name="fixture-target", inbounds=[ProxyInbound(tag="managed-a")])
    other_node = Group(name="fixture-other", inbounds=[ProxyInbound(tag="managed-b")])
    disabled_group = Group(name="fixture-off", is_disabled=True, inbounds=list(managed.inbounds))
    db.add_all([own, other, managed, other_node, disabled_group])
    await db.flush()
    eligible = subscription(own, managed)
    core_managed = subscription(other, managed, entitlement_revision=4, policy_revision=2)
    expired = subscription(own, managed)
    expired.expire = now - timedelta(minutes=5)
    db.add_all([
        eligible, core_managed, expired, subscription(other, other_node), subscription(other, disabled_group),
        subscription(own, managed, status=SubscriptionStatus.disabled),
        subscription(other, managed, entitlement="payment_required", entitlement_revision=5),
        subscription(other, managed, data_limit=100, used_traffic=100),
    ])
    await db.flush()
    return own.id, eligible.uuid, core_managed.uuid


async def seed_node(db, node: str, profile: CoreConfig, tag: str, now: datetime, *, supported: bool) -> None:
    await db.execute(insert(registrations).values(
        node_uuid=node, secret_hash="synthetic-only", display_name="Disposable test Node",
        status="approved", agent_version="test", created_at=now, last_seen_at=now,
        capabilities=["xray.protobuf.binary"] + ([CAPABILITY] if supported else []),
    ))
    await db.execute(insert(xray_desired).values(
        node_uuid=node, generation=GENERATION, applied_generation=GENERATION,
        action="reconfigure", image_version="fixture", config=profile.config, region="synthetic",
        source_core_id=profile.id, runtime_status="running", updated_at=now, reported_at=now,
    ))
    await db.execute(insert(bindings).values(node_uuid=node, inbound_tag=tag, created_at=now))


async def seed(sessions) -> Scenario:
    target, other, old = (str(uuid4()) for _ in range(3))
    now = datetime.now(UTC)
    async with sessions() as db:
        profile = CoreConfig(name="fixture-profile-a", config=configuration("managed-a"))
        sibling = CoreConfig(name="fixture-profile-b", config=configuration("managed-b"))
        db.add_all([profile, sibling])
        await db.flush()
        await seed_node(db, target, profile, "managed-a", now, supported=True)
        await seed_node(db, other, sibling, "managed-b", now, supported=True)
        await seed_node(db, old, sibling, "managed-b", now, supported=False)
        await db.execute(insert(blaze_desired).values(
            node_uuid=target, generation=3, applied_generation=3, action="deploy", runtime_status="running",
            config={"fixture": "independent engine"}, updated_at=now,
        ))
        await db.execute(insert(sweep).values(id=1, requested_revision=21))
        await db.execute(insert(deferred).values(node_uuid=other, attempts=1, next_attempt_at=now))
        owner, eligible, managed = await seed_subjects(db, now)
        await db.commit()
        return Scenario(target, other, old, profile.id, sibling.id, owner, eligible, managed)


def actor(sample: Scenario, *, scope: int = 2, update_core: bool = True, is_owner: bool = False) -> AdminDetails:
    return AdminDetails(id=sample.owner, username="qa-manual-sync", role={
        "is_owner": is_owner,
        "permissions": {"nodes": {"update_core": update_core}, "subscriptions": {"read": {"scope": scope}}},
    })


def route(node: str) -> str:
    return f"/api/node-registry/{node}/xray/subscriptions/sync"


def build_client(sessions, principal: AdminDetails) -> AsyncClient:
    app = FastAPI()
    app.include_router(node_registry_router)

    async def session():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current] = lambda: principal
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://synthetic")


async def snapshot(sessions) -> tuple[dict[str, dict], dict]:
    async with sessions() as db:
        xray = await db.execute(select(xray_desired))
        other = {}
        for table in (blaze_desired, bindings, sweep, deferred, CoreConfig.__table__, Subscription.__table__):
            values = await db.execute(select(table).order_by(*table.primary_key.columns))
            other[table.name] = [dict(row) for row in values.mappings()]
        return {row["node_uuid"]: dict(row) for row in xray.mappings()}, other


async def assert_denied(sessions, sample: Scenario) -> None:
    principals = (actor(sample, scope=1), actor(sample, scope=0), actor(sample, update_core=False))
    for principal in principals:
        async with build_client(sessions, principal) as client:
            assert (await client.get(route(sample.target))).status_code == 403
            assert (await client.post(route(sample.target), json=sample.request())).status_code == 403
    async with build_client(sessions, actor(sample, scope=0, update_core=False, is_owner=True)) as owner:
        result = await owner.get(route(sample.target))
        assert result.status_code == 200 and result.json()["status"] == "ready"


async def assert_invalid(sessions, sample: Scenario) -> None:
    async with build_client(sessions, actor(sample)) as client:
        for body, code in (
            (sample.request(confirmed=False), 422),
            (sample.request(expected_generation=GENERATION - 1), 409),
            (sample.request(expected_source_core_id=None), 409),
        ):
            response = await client.post(route(sample.target), json=body)
            assert response.status_code == code, response.text
        omitted_source = {key: value for key, value in sample.request().items() if key != "expected_source_core_id"}
        assert (await client.post(route(sample.target), json=omitted_source)).status_code == 422
        old_report = await client.get(route(sample.old))
        assert old_report.status_code == 200 and old_report.json()["status"] == "unsupported"
        stale_agent = await client.post(
            route(sample.old), json=sample.request(expected_source_core_id=sample.sibling_profile),
        )
        assert stale_agent.status_code == 409, stale_agent.text


async def queue_only_target(sessions, sample: Scenario) -> None:
    async with build_client(sessions, actor(sample)) as client:
        report = await client.get(route(sample.target))
        assert report.status_code == 200, report.text
        assert report.json()["status"] == "ready" and report.json()["source_core_id"] == sample.profile
        assert report.json()["applied_generation"] == GENERATION
        queued = await client.post(route(sample.target), json=sample.request())
        assert queued.status_code == 202, queued.text
        assert queued.json() == {
            "node_uuid": sample.target, "engine": "xray", "source_core_id": sample.profile,
            "generation": GENERATION + 1, "status": "queued",
        }
        pending = await client.get(route(sample.target))
        assert pending.status_code == 200 and pending.json()["status"] == "pending"
        assert pending.json()["applied_generation"] == GENERATION
        duplicate = await client.post(route(sample.target), json=sample.request(expected_generation=GENERATION + 1))
        assert duplicate.status_code == 409, duplicate.text


def assert_target_state_only(before, after, sample: Scenario) -> None:
    original, old_state = before
    revised, current_state = after
    assert old_state == current_state, "manual sync did not write profiles, grants, other engine or global sweeps"
    assert revised[sample.other] == original[sample.other]
    assert revised[sample.old] == original[sample.old]
    actual = revised[sample.target]
    expected = original[sample.target] | {
        "generation": GENERATION + 1, "action": "sync_users", "runtime_status": "pending",
        "updated_at": actual["updated_at"],
    }
    assert actual == expected


def assert_projected_subjects(original: dict, projected: dict, expected: set[UUID]) -> None:
    clients = projected["inbounds"][0]["settings"]["clients"]
    assert {client["email"] for client in clients} == {str(uid) for uid in expected}
    assert original["inbounds"][0]["settings"]["clients"] == [], "never persist injected credentials"
    assert projected["inbounds"][1] == original["inbounds"][1]
    assert projected["inbounds"][1]["settings"]["clients"] == [MANUAL_CLIENT]
    assert projected["outbounds"] == original["outbounds"] and projected["routing"] == original["routing"]


async def assert_current_admission(sessions, sample: Scenario, config: dict) -> None:
    async with sessions() as db:
        first = await inject_managed_subscriptions(db, sample.target, config)
        assert_projected_subjects(config, first, {sample.eligible, sample.core_managed})
        await db.execute(update(Subscription).where(Subscription.uuid == sample.core_managed).values(
            entitlement="suspended", entitlement_revision=5,
        ))
        await db.commit()
        current = await inject_managed_subscriptions(db, sample.target, config)
        assert_projected_subjects(config, current, {sample.eligible})


async def test_manual_sync_is_one_confirmed_target_and_preserves_every_other_scope(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'manual-subscription-sync.db'}")
    monkeypatch.setattr(subscription_admission, "dev_unpaid_access_enabled", lambda: False)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        sample = await seed(sessions)
        before = await snapshot(sessions)
        await assert_denied(sessions, sample)
        await assert_invalid(sessions, sample)
        assert await snapshot(sessions) == before
        await queue_only_target(sessions, sample)
        after = await snapshot(sessions)
        assert_target_state_only(before, after, sample)
        await assert_current_admission(sessions, sample, after[0][sample.target]["config"])
    finally:
        await engine.dispose()
