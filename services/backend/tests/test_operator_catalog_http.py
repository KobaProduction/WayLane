"""Synthetic operator HTTP verification on disposable TimescaleDB."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, Mock
from uuid import UUID

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.db import Base, get_db
from app.db.models import Admin, AdminRole, Group, ProxyHost, Subscription, SubscriptionHWID, SubscriptionStatus
from app.models.admin import AdminDetails
from app.models.settings import HWIDSettings
from app.routers import host, subscriptions
from app.routers.authentication import get_current
from tests.database import isolated_engine

pytestmark = pytest.mark.asyncio

VISIBLE = (
    UUID("a1100000-0000-4000-8000-000000000001"),
    UUID("a1100000-0000-4000-8000-000000000002"),
    UUID("b1100000-0000-4000-8000-000000000003"),
)
OUTSIDE = UUID("a1100000-0000-4000-8000-000000000005")


async def _create_all(engine):
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


def _actor(admin_id, role_id, allowed):
    return AdminDetails(id=admin_id, username="qa-operator", role={
        "id": role_id,
        "permissions": {"subscriptions": {"read": {"scope": 1}}, "groups": {"read_simple": True}, "hosts": {"update": True}},
        "access": {"allowed_group_ids": allowed},
    })


async def _seed(catalog_sessions):
    async with catalog_sessions() as db:
        role = AdminRole(name="test-scope")
        visible_groups = [Group(name="КАТАЛОГ тест", inbounds=[]), Group(name="old", inbounds=[], is_disabled=True)]
        hidden = Group(name="hidden", inbounds=[])
        db.add_all([role, *visible_groups, hidden])
        await db.flush()
        caller = Admin(username="qa-operator", hashed_password="unused", role_id=role.id)
        other = Admin(username="qa-other", hashed_password="unused", role_id=role.id)
        db.add_all([caller, other])
        await db.flush()
        for uid, used, group in zip(VISIBLE, (1, 13, 30), (visible_groups[0], visible_groups[1], hidden)):
            subscription = Subscription(uuid=uid, admin_id=caller.id, used_traffic=used, status=SubscriptionStatus.disabled)
            subscription.groups = [group]
            db.add(subscription)
        foreign = Subscription(uuid=OUTSIDE, admin_id=other.id, used_traffic=50, status=SubscriptionStatus.disabled)
        foreign.groups = visible_groups
        db.add(foreign)
        actor = _actor(caller.id, role.id, [group.id for group in visible_groups])
        await db.commit()
        return actor, [group.id for group in visible_groups], hidden.id


def _app(sessions, actor):
    app = FastAPI()
    app.include_router(subscriptions.router)
    app.include_router(host.router)

    async def session():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current] = lambda: actor
    return app


async def _activity_order(engine, monkeypatch):
    await _create_all(engine)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    actor, groups, hidden = await _seed(sessions)
    actor = _actor(actor.id, actor.role.id, [*groups, hidden])
    async with sessions() as db:
        for uid, day in zip(VISIBLE[:2], (2, 1)):
            row = await db.get(Subscription, uid)
            row.online_at = datetime(2026, 1, day, tzinfo=UTC)
        await db.commit()
    monkeypatch.setattr(subscriptions, "hwid_settings", AsyncMock(return_value=HWIDSettings()))
    async with AsyncClient(transport=ASGITransport(app=_app(sessions, actor)), base_url="http://synthetic") as client:
        for sort, order in (("-last_traffic_at", (0, 1, 2)), ("last_traffic_at", (1, 0, 2))):
            response = await client.get("/api/subscriptions", params={"sort": sort})
            assert response.status_code == 200, response.text
            assert [item["uuid"] for item in response.json()["items"]] == [str(VISIBLE[i]) for i in order]


async def _catalog(engine, monkeypatch):
    await _create_all(engine)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    actor, groups, hidden = await _seed(sessions)
    monkeypatch.setattr(subscriptions, "hwid_settings", AsyncMock(return_value=HWIDSettings()))
    async with AsyncClient(transport=ASGITransport(app=_app(sessions, actor)), base_url="http://synthetic") as client:
        filters = [("uuid_search", "A110-"), ("technical_status", "disabled"), ("sort", "-used_traffic")]
        joined = filters + [("group_ids", str(group)) for group in groups]
        response = await client.get("/api/subscriptions", params=[*joined, ("limit", "1")])
        assert response.status_code == 200, response.text
        assert response.json()["total"] == 2 and "owner_scope_id" not in response.json()
        row, = response.json()["items"]
        assert row["uuid"] == str(VISIBLE[1]) and row["used_traffic"] == 13
        second = (await client.get("/api/subscriptions", params=[*joined, ("limit", "1"), ("offset", "1")])).json()
        assert second["total"] == 2 and second["items"][0]["uuid"] == str(VISIBLE[0])
        hidden_filter = await client.get("/api/subscriptions", params={"group_ids": hidden})
        assert hidden_filter.status_code == 200 and hidden_filter.json()["total"] == 0
        exact = await client.get("/api/subscriptions", params={"uuid_search": str(VISIBLE[0]).upper()})
        assert exact.status_code == 200 and exact.json()["total"] == 1
        outside = await client.get("/api/subscriptions", params={"uuid_search": str(OUTSIDE)})
        assert outside.status_code == 200 and outside.json()["total"] == 0
        browse = await client.get("/api/subscriptions/group-options", params={"for_catalog": True})
        assert browse.status_code == 200 and {g["id"] for g in browse.json()["groups"]} == set(groups)
        matching = await client.get("/api/subscriptions/group-options", params={"for_catalog": True, "search": "каталог"})
        assert matching.status_code == 200 and matching.json()["total"] == 1
        assert (await client.get("/api/subscriptions/group-options")).status_code == 403
        assert (await client.get("/api/subscriptions", params={"uuid_search": "*"})).status_code == 422


def _owner_reader(actor, *, subscription_scope: int, read_admins: bool):
    return AdminDetails(id=actor.id, username=actor.username, role={
        "id": actor.role.id,
        "permissions": {"subscriptions": {"read": {"scope": subscription_scope}}, "admins": {"read": read_admins}},
    })


async def _owner_preview_request(sessions, actor, owner_id):
    async with AsyncClient(transport=ASGITransport(app=_app(sessions, actor)), base_url="http://synthetic") as client:
        return await client.get("/api/subscriptions", params={"owner_id": owner_id})


async def _assert_owner_scope(sessions, actor, other_id):
    own = await _owner_preview_request(sessions, actor, actor.id)
    assert own.status_code == 200 and own.json()["total"] == len(VISIBLE)
    assert own.json()["owner_scope_id"] == actor.id
    admin_reader = _owner_reader(actor, subscription_scope=1, read_admins=True)
    subscriptions_reader = _owner_reader(actor, subscription_scope=2, read_admins=False)
    for reader in (actor, admin_reader, subscriptions_reader):
        hidden = await _owner_preview_request(sessions, reader, other_id)
        absent = await _owner_preview_request(sessions, reader, other_id + 1_000)
        assert hidden.status_code == absent.status_code == 403
        assert hidden.json() == absent.json()


async def _assert_visible_owner_page(sessions, actor, other_id):
    reader = _owner_reader(actor, subscription_scope=2, read_admins=True)
    scoped = await _owner_preview_request(sessions, reader, other_id)
    assert scoped.status_code == 200 and scoped.json()["total"] == 1
    assert scoped.json()["owner_scope_id"] == other_id
    assert scoped.json()["owner_scope_name"] == "qa-other"
    row, = scoped.json()["items"]
    assert "owner" not in row
    assert row["uuid"] == str(OUTSIDE) and "admin_id" not in row and "owner_id" not in row
    empty = await _owner_preview_request(sessions, reader, other_id + 1_000)
    assert empty.status_code == 200 and empty.json()["items"] == []
    assert empty.json()["owner_scope_id"] == other_id + 1_000
    invalid = await _owner_preview_request(sessions, reader, 0)
    assert invalid.status_code == 422


async def _assert_owner_column(sessions, actor, other_id):
    for allowed in (False, True):
        reader = _owner_reader(actor, subscription_scope=2, read_admins=allowed)
        async with AsyncClient(transport=ASGITransport(app=_app(sessions, reader)), base_url="http://synthetic") as client:
            response = await client.get("/api/subscriptions")
        assert response.status_code == 200
        items = response.json()["items"]
        if allowed:
            other = next(row for row in items if row["uuid"] == str(OUTSIDE))
            assert other["owner"] == {"id": other_id, "username": "qa-other"}
        else:
            assert all("owner" not in row for row in items)


async def _assert_hidden_panel_owner(sessions, actor, other_id):
    async with sessions() as db:
        other = await db.get(Admin, other_id)
        other.role = AdminRole(name="hidden-owner", is_owner=True)
        await db.commit()
    reader = _owner_reader(actor, subscription_scope=2, read_admins=True)
    async with AsyncClient(transport=ASGITransport(app=_app(sessions, reader)), base_url="http://synthetic") as client:
        page = (await client.get("/api/subscriptions")).json()
        row = next(item for item in page["items"] if item["uuid"] == str(OUTSIDE))
        assert "owner" not in row
    scoped = await _owner_preview_request(sessions, reader, other_id)
    assert scoped.json()["total"] == 0 and "owner_scope_name" not in scoped.json()
    reader.role.is_owner = True
    visible = await _owner_preview_request(sessions, reader, other_id)
    assert visible.json()["owner_scope_name"] == "qa-other"


async def _owner_preview(engine, monkeypatch):
    await _create_all(engine)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    actor, _, _ = await _seed(sessions)
    monkeypatch.setattr(subscriptions, "hwid_settings", AsyncMock(return_value=HWIDSettings()))
    async with sessions() as db:
        other_id = await db.scalar(select(Admin.id).where(Admin.username == "qa-other"))
    await _assert_owner_scope(sessions, actor, other_id)
    await _assert_visible_owner_page(sessions, actor, other_id)
    await _assert_owner_column(sessions, actor, other_id)
    await _assert_hidden_panel_owner(sessions, actor, other_id)


async def _detail_limits(engine, monkeypatch):
    await _create_all(engine)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    actor, _, _ = await _seed(sessions)
    policy = HWIDSettings(enabled=True, fallback_limit=5)
    monkeypatch.setattr(subscriptions, "hwid_settings", AsyncMock(return_value=policy))
    async with sessions() as db:
        db.add(SubscriptionHWID(subscription_uuid=VISIBLE[0], hwid="test-device"))
        row = await db.scalar(select(Subscription).where(Subscription.uuid == VISIBLE[1]))
        row.hwid_limit = 3
        await db.commit()
    async with AsyncClient(transport=ASGITransport(app=_app(sessions, actor)), base_url="http://synthetic") as client:
        hidden = await client.get(f"/api/subscriptions/{VISIBLE[0]}")
        assert hidden.json()["device_count"] is None
        assert (await client.get(f"/api/subscriptions/{OUTSIDE}")).status_code == 404
    await _assert_device_limits(sessions, actor, policy)


async def _assert_device_limits(sessions, actor, policy):
    reader = AdminDetails(id=actor.id, username=actor.username, role={
        "id": actor.role.id, "permissions": {"subscriptions": {"read": True}, "hwids": {"read": True}},
    })
    async with AsyncClient(transport=ASGITransport(app=_app(sessions, reader)), base_url="http://synthetic") as client:
        inherited = (await client.get(f"/api/subscriptions/{VISIBLE[0]}")).json()
        assert inherited["device_count"] == 1 and inherited["effective_device_limit"] == 5
        own = (await client.get(f"/api/subscriptions/{VISIBLE[1]}")).json()
        assert own["device_count"] == 0 and own["effective_device_limit"] == 3
        assert own["inherited_device_tracking"] and own["inherited_device_limit"] == 5
        policy.enabled = False
        disabled = (await client.get(f"/api/subscriptions/{VISIBLE[0]}")).json()
        assert not disabled["inherited_device_tracking"] and disabled["device_count"] is None


async def _host_order(engine, monkeypatch):
    await _create_all(engine)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    actor, _, _ = await _seed(sessions)
    monkeypatch.setattr(host.RuntimeHostWrites, "refresh_cache", AsyncMock())
    monkeypatch.setattr(host.RuntimeHostWrites, "announce", Mock())
    async with sessions() as db:
        a = ProxyHost(remark="fresh metadata", priority=3, port=11443, path="/test", allowinsecure=False, status=[], alpn=[])
        b = ProxyHost(remark="other", priority=10, port=443, path=None, allowinsecure=False, status=[], alpn=[])
        db.add_all([a, b])
        await db.commit()
    body = {"expected": [{"id": a.id, "priority": 3}, {"id": b.id, "priority": 10}], "ordered": [b.id, a.id]}
    async with AsyncClient(transport=ASGITransport(app=_app(sessions, actor)), base_url="http://synthetic") as client:
        assert (await client.post("/api/hosts/order", json=body)).status_code == 204
        assert (await client.post("/api/hosts/order", json=body)).status_code == 409
        async with sessions() as db:
            fresh = await db.get(ProxyHost, a.id)
            assert fresh.remark == a.remark and fresh.port == a.port and fresh.priority == 1
            old = await db.get(ProxyHost, b.id)
            assert old.priority == 0
            await db.delete(old)
            await db.commit()
        assert (await client.post("/api/hosts/order", json=body)).status_code == 409
        async with sessions() as db:
            rows = (await db.scalars(select(ProxyHost))).all()
            assert [row.id for row in rows] == [a.id]


@pytest.mark.parametrize("scenario", [_catalog, _activity_order, _host_order, _owner_preview, _detail_limits])
async def test_catalog_workflows_timescale(tmp_path, monkeypatch, scenario):
    engine = isolated_engine()
    try:
        await scenario(engine, monkeypatch)
    finally:
        await engine.dispose()


@pytest.mark.postgres
@pytest.mark.parametrize("scenario", [_catalog, _activity_order, _host_order, _owner_preview, _detail_limits])
async def test_catalog_workflows_postgres(postgres_engine, monkeypatch, scenario):
    await scenario(postgres_engine, monkeypatch)
