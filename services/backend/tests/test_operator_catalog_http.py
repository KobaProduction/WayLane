"""Synthetic operator HTTP verification on disposable SQLite and PostgreSQL."""

from unittest.mock import AsyncMock, Mock
from uuid import UUID

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base, get_db
from app.db.models import Admin, AdminRole, Group, ProxyHost, Subscription, SubscriptionStatus
from app.models.admin import AdminDetails
from app.models.settings import HWIDSettings
from app.routers import host, subscriptions
from app.routers.authentication import get_current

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
        assert response.json()["total"] == 2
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


@pytest.mark.parametrize("scenario", [_catalog, _host_order])
async def test_catalog_workflows_sqlite(tmp_path, monkeypatch, scenario):
    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "catalog-test.db"))
    try:
        await scenario(engine, monkeypatch)
    finally:
        await engine.dispose()


@pytest.mark.postgres
@pytest.mark.parametrize("scenario", [_catalog, _host_order])
async def test_catalog_workflows_postgres(postgres_engine, monkeypatch, scenario):
    await scenario(postgres_engine, monkeypatch)
