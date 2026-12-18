"""Role-scoped group counts and mutation responses on disposable SQLite/PostgreSQL."""

from dataclasses import dataclass
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base, get_db
from app.db.models import Admin, AdminRole, Group, Subscription
from app.group_catalog import adapters as store
from app.models.admin import AdminDetails
from app.routers import group
from app.routers.authentication import get_current

pytestmark = pytest.mark.asyncio


@dataclass(frozen=True)
class Sample:
    own_admin: int
    other_admin: int
    mixed: int
    foreign_only: int
    own_uuid: str
    other_uuid: str


async def seed(engine, sessions) -> Sample:
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with sessions() as db:
        role = AdminRole(name="fixture-group-count")
        db.add(role)
        await db.flush()
        own = Admin(username="count-own", hashed_password="unused", role_id=role.id)
        other = Admin(username="count-other", hashed_password="unused", role_id=role.id)
        mixed = Group(name="mixed", inbounds=[])
        foreign = Group(name="foreign-only", inbounds=[])
        db.add_all([own, other, mixed, foreign])
        await db.flush()
        mine = Subscription(uuid=uuid4(), admin_id=own.id)
        theirs = Subscription(uuid=uuid4(), admin_id=other.id)
        mine.groups = [mixed]
        theirs.groups = [mixed, foreign]
        db.add_all([mine, theirs])
        await db.commit()
        return Sample(own.id, other.id, mixed.id, foreign.id, str(mine.uuid), str(theirs.uuid))


def principal(sample: Sample, admin_id: int | None, read: int, *, owner: bool = False) -> AdminDetails:
    return AdminDetails(id=admin_id, username="group-count-test", role={
        "is_owner": owner,
        "permissions": {
            "groups": {"create": True, "read": True, "update": True},
            "subscriptions": {"read": {"scope": read}},
        },
        "access": {"allowed_group_ids": [sample.mixed, sample.foreign_only]},
    })


def client_for(sessions, actor: AdminDetails) -> AsyncClient:
    app = FastAPI()
    app.include_router(group.router)

    async def session():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current] = lambda: actor
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://synthetic")


def assert_count(group_record: dict, scope: str, expected: int) -> None:
    assert group_record["count_scope"] == scope
    assert type(group_record["total_users"]) is int and group_record["total_users"] == expected
    assert "total_subscriptions" not in group_record


async def assert_reads(client, sample: Sample, scope: str, expected: tuple[int, int], members: set[str]) -> None:
    listing = await client.get("/api/groups")
    assert listing.status_code == 200 and listing.json()["total"] == 2
    indexed = {record["id"]: record for record in listing.json()["groups"]}
    for group_id, count in zip((sample.mixed, sample.foreign_only), expected, strict=True):
        assert_count(indexed[group_id], scope, count)
        detail = await client.get(f"/api/group/{group_id}")
        assert detail.status_code == 200
        assert_count(detail.json(), scope, count)
    assigned = await client.get(f"/api/group/{sample.mixed}/subscriptions")
    if scope == "unavailable":
        assert assigned.status_code == 403
        return
    assert assigned.status_code == 200
    assert assigned.json()["total"] == expected[0]
    assert set(assigned.json()["uuids"]) == members
    empty_for_own = await client.get(f"/api/group/{sample.foreign_only}/subscriptions")
    assert empty_for_own.json()["total"] == expected[1]


async def assert_echoes(client, sample: Sample, scope: str, expected: int) -> None:
    changed = await client.put(f"/api/group/{sample.mixed}", json={"name": "mixed", "is_disabled": False})
    assert changed.status_code == 200, changed.text
    assert_count(changed.json(), scope, expected)
    created = await client.post("/api/group", json={"name": f"created-{scope}", "inbound_tags": ["fixture"]})
    assert created.status_code == 201, created.text
    assert_count(created.json(), scope, 0)
    bulk = await client.post("/api/groups/bulk/disable", json={"ids": [sample.mixed]})
    assert bulk.status_code == 200 and bulk.json() == {"groups": ["mixed"], "count": 1}


def request_cases(sample: Sample):
    everything = {sample.own_uuid, sample.other_uuid}
    return (
        (principal(sample, sample.own_admin, 0, owner=True), "all", (2, 1), everything),
        (principal(sample, sample.own_admin, 2), "all", (2, 1), everything),
        (principal(sample, sample.own_admin, 1), "own", (1, 0), {sample.own_uuid}),
        (principal(sample, sample.other_admin, 1), "own", (1, 1), {sample.other_uuid}),
        (principal(sample, sample.own_admin, 0), "unavailable", (0, 0), set()),
        (principal(sample, None, 1), "unavailable", (0, 0), set()),
    )


async def exercise_group_scope(engine, monkeypatch) -> None:
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    sample = await seed(engine, sessions)
    monkeypatch.setattr(group, "sync_subscriptions", AsyncMock())
    monkeypatch.setattr(group, "require_runtime_inbounds", AsyncMock())
    monkeypatch.setattr(store, "sync_users_allocations", AsyncMock())
    monkeypatch.setattr(group, "emit_group_creation", Mock())
    monkeypatch.setattr(group, "emit_group_modification", Mock())
    monkeypatch.setattr(group, "emit_group_status", Mock())
    tested_echoes = set()
    for actor, scope, counts, members in request_cases(sample):
        async with client_for(sessions, actor) as client:
            await assert_reads(client, sample, scope, counts, members)
            if scope not in tested_echoes and actor.id is not None:
                await assert_echoes(client, sample, scope, counts[0])
                tested_echoes.add(scope)
    for result, scope in zip(group.emit_group_status.call_args_list, ("all", "own", "unavailable"), strict=True):
        assert_count(result.args[0].model_dump(mode="json"), scope, {"all": 2, "own": 1, "unavailable": 0}[scope])


async def test_group_scope_sqlite(tmp_path, monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "group-member-count.db"))
    try:
        await exercise_group_scope(engine, monkeypatch)
    finally:
        await engine.dispose()


@pytest.mark.postgres
async def test_group_scope_postgres(postgres_engine, monkeypatch):
    await exercise_group_scope(postgres_engine, monkeypatch)
