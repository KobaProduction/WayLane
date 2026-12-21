"""Verify live Core command admission on isolated independent database sessions."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.dialects import mysql
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core_mutation.adapters import command as operation
from app.core_runtime.adapters.keypair import generate_wireguard_keypair
from app.core_wireguard_deployment.adapters import SqlWireGuardSubnetInventory
from app.db.base import Base
from app.db.crud.wireguard import reconcile_wireguard_subnets, sync_users_allocations
from app.db.models import CoreConfig, CoreType, Subscription, SubscriptionHWID, WireGuardSubnet
from app.models.core import CoreCreate
from app.routers import core as routes
from tests.test_tls_preset_postgres import wait_for_lock
from tests.wireguard_fixtures import xray_wireguard

ACTOR = SimpleNamespace(username="synthetic-wg-fixture")
SHARED = "10.121.0.1/24"
PARTIAL = "10.121.0.129/25"
UNRELATED = "10.122.0.1/24"


@pytest.fixture(autouse=True)
def isolate_runtime(monkeypatch):
    for name in ("update_core", "get_core"):
        monkeypatch.setattr(operation.core_manager, name, AsyncMock(return_value=None))
    for name in ("create_core", "modify_core"):
        monkeypatch.setattr(operation.notification, name, AsyncMock())
    monkeypatch.setattr(operation, "refresh_all_hosts_from_store", AsyncMock())


def _plain(name):
    return CoreCreate(name=name, type="xray", config={
        "inbounds": [{
            "tag": "fixture-local", "listen": "127.0.0.1", "port": 1080, "protocol": "vless",
            "settings": {"clients": [], "decryption": "none"},
        }],
        "outbounds": [{"tag": "direct", "protocol": "freedom"}],
    })


def _wireguard(name, address):
    key, _ = generate_wireguard_keypair()
    return CoreCreate(name=name, type="xray", config=xray_wireguard(name, key, [address]))


def _xray_wireguard(name, address, *, exclude=None):
    key, _ = generate_wireguard_keypair()
    return CoreCreate(name=name, type="xray", exclude_inbound_tags=exclude, config={
        "inbounds": [{
            "tag": "fixture-tag", "protocol": "wireguard", "port": 51821,
            "settings": {"secretKey": key, "address": [address], "peers": [], "mtu": 1380},
        }],
        "outbounds": [{"tag": "direct", "protocol": "freedom"}],
    })


async def _create(db, body):
    return await routes.create_core_config(body, admin=ACTOR, db=db)


async def _modify(db, row, body):
    return await routes.modify_core_config(row.id, False, body, admin=ACTOR, db=db)


async def _tables(engine):
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


async def _names(db):
    return set((await db.scalars(select(CoreConfig.name))).all())


async def _observe_while_command_is_pending(command, observation):
    sensor = asyncio.create_task(observation)
    try:
        done, _ = await asyncio.wait((command, sensor), timeout=6, return_when=asyncio.FIRST_COMPLETED)
        if command in done:
            raise AssertionError("Core command exited before the expected lock observation") from command.exception()
        if sensor not in done:
            pytest.fail("No lock observation while the Core command was pending")
        await sensor
    finally:
        if not sensor.done():
            sensor.cancel()
            await asyncio.gather(sensor, return_exceptions=True)


@pytest_asyncio.fixture
async def sessions(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'wg-inventory.db'}")
    try:
        async with engine.connect() as conn:
            await conn.execute(text("PRAGMA journal_mode=WAL"))
        await _tables(engine)
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_sqlite_guard_does_not_restart_the_callers_write_transaction(sessions):
    async with sessions() as db:
        core = await _create(db, _plain("default"))
        assert core.id == 1
        await db.execute(text("CREATE TABLE fixture_caller_write (marker VARCHAR(20))"))
        await db.commit()
        await db.execute(text("INSERT INTO fixture_caller_write VALUES ('preserve')"))
        await _create(db, _wireguard("first", SHARED))
        await _create(db, _wireguard("identical", "10.121.0.2/24"))
        with pytest.raises(HTTPException, match="overlaps") as denied:
            await _create(db, _wireguard("partial", PARTIAL))
        assert denied.value.status_code == 400
        assert await db.scalar(text("SELECT marker FROM fixture_caller_write")) == "preserve"
        default = await db.get(CoreConfig, core.id, populate_existing=True)
        assert default.revision == 1 and default.config == core.config
        assert await _names(db) == {"default", "first", "identical"}


@pytest.mark.asyncio
async def test_retired_distinct_subnet_and_peer_state_survive_native_reconciliation(sessions):
    archived = CoreConfig(name="history", type=CoreType.wg,
                          config={"interface_name": "retired", "address": ["198.19.0.1/24"]})
    pool = WireGuardSubnet(network="198.19.0.0/24", next_offset=8, free_offsets=[3])
    user = Subscription(proxy_settings={"wireguard": {"peer_ips": ["198.19.0.2/32"]}})
    async with sessions() as db:
        db.add_all([archived, pool, user])
        await db.commit()
        assert await sync_users_allocations(db, [user], tags_by_subscription={user.uuid: {"retired"}}) == []
        assert await reconcile_wireguard_subnets(db) == []
        await db.commit()
        await db.refresh(pool)
        await db.refresh(user)
        assert user.proxy_settings["wireguard"]["peer_ips"] == ["198.19.0.2/32"]
        assert pool.next_offset == 8 and pool.free_offsets == [3]


@pytest.mark.asyncio
async def test_rebuild_keeps_live_device_slots_and_drops_replaced_subnets(sessions, monkeypatch):
    from app.db.crud import wireguard, wireguard_leases

    async with sessions() as db:
        core = CoreConfig(name="mobile", config=_wireguard("mobile", SHARED).config)
        user = Subscription(proxy_settings={})
        db.add_all([core, user])
        await db.flush()
        tags = {user.uuid: {"mobile"}}
        monkeypatch.setattr(wireguard, "get_subscriptions_accessible_tags_by_inbound_tags", AsyncMock(return_value=tags))
        await sync_users_allocations(db, [user], tags_by_subscription=tags)
        for hwid in ("one", "two"):
            device = SubscriptionHWID(subscription_uuid=user.uuid, hwid=hwid)
            db.add(device)
            await db.flush()
            pools = await wireguard.DevicePools.lock(db, {"mobile"})
            rows = await wireguard_leases.owned_leases(db, [user.uuid])
            targets = pools.targets(user.proxy_settings, {"mobile"})
            await wireguard_leases.claim(db, device.id, rows, targets, pools)
        await db.commit()
        await reconcile_wireguard_subnets(db)
        bindings = await wireguard_leases.owned_leases(db, [user.uuid])
        assert [row.address for row in bindings] == ["10.121.0.2/32", "10.121.0.3/32"]
        core.config = _wireguard("mobile", UNRELATED).config
        await db.flush()
        await reconcile_wireguard_subnets(db)
        assert not await wireguard_leases.owned_leases(db, [user.uuid])
        await db.refresh(user)
        assert user.proxy_settings["wireguard"]["peer_ips"] == ["10.122.0.2/32"]


@pytest.mark.asyncio
async def test_group_removal_returns_device_only_address_to_the_pool(sessions):
    from app.db.crud import wireguard, wireguard_leases

    async with sessions() as db:
        core = CoreConfig(name="mobile", config=_wireguard("mobile", SHARED).config)
        user = Subscription(proxy_settings={})
        db.add_all([core, user])
        await db.flush()
        device = SubscriptionHWID(subscription_uuid=user.uuid, hwid="test")
        db.add(device)
        await db.flush()
        pools = await wireguard.DevicePools.lock(db, {"mobile"})
        targets = pools.targets({}, {"mobile"})
        _, first = await wireguard_leases.claim(db, device.id, [], targets, pools)
        await db.commit()
        await sync_users_allocations(db, [user], tags_by_subscription={user.uuid: set()})
        await db.commit()
        assert await wireguard_leases.owned_leases(db, [user.uuid]) == []
        pools = await wireguard.DevicePools.lock(db, {"mobile"})
        assert [pools.take(key) for key in targets] == first == ["10.121.0.2/32"]


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_group_patch_waits_for_pool_before_locking_subscription(postgres_engine, postgres_sessions, monkeypatch):
    from app.db.crud.hwid import _lock_subscription
    from app.db.crud.wireguard import DevicePools
    from app.routers import subscriptions

    await _tables(postgres_engine)
    async with postgres_sessions() as seed:
        owner = Subscription(proxy_settings={})
        seed.add_all([owner, CoreConfig(name="mobile", config=_wireguard("mobile", SHARED).config)])
        await seed.commit()
    async with postgres_sessions() as feed, postgres_sessions() as edit, postgres_sessions() as observer:
        await DevicePools.lock(feed, {"mobile"})
        feed_pid = await feed.scalar(text("select pg_backend_pid()"))
        edit_pid = await edit.scalar(text("select pg_backend_pid()"))

        async def locked(db, uuid, *args, **kwargs):
            assert kwargs["lock"]
            await _lock_subscription(db, uuid)
            raise HTTPException(409, "stale version")

        monkeypatch.setattr(subscriptions, "_find_subscription", locked)
        patch = asyncio.create_task(subscriptions.edit_standalone_subscription(
            owner.uuid, SimpleNamespace(group_ids=[]), db=edit, admin=ACTOR,
        ))
        try:
            await _observe_while_command_is_pending(patch, wait_for_lock(observer, edit_pid, feed_pid))
            await asyncio.wait_for(_lock_subscription(feed, owner.uuid), timeout=3)
            await feed.commit()
            with pytest.raises(HTTPException, match="stale version"):
                await asyncio.wait_for(patch, timeout=5)
        finally:
            patch.cancel()
            await asyncio.gather(patch, return_exceptions=True)


@pytest.mark.asyncio
async def test_sqlite_stale_snapshot_cannot_promote_or_lose_the_committed_range(sessions):
    async with sessions() as old, sessions() as current:
        await _create(current, _plain("default"))
        await old.execute(text("BEGIN"))
        assert await _names(old) == {"default"}
        await _create(current, _wireguard("new", SHARED))
        with pytest.raises(HTTPException, match="inventory is busy") as locked:
            await _create(old, _wireguard("loser", PARTIAL))
        assert locked.value.status_code == 409
        assert not old.in_transaction()
        with pytest.raises(HTTPException, match="overlaps") as overlaps:
            await _create(old, _wireguard("loser", PARTIAL))
        assert overlaps.value.status_code == 400
        assert await _names(old) == {"default", "new"}


@pytest.mark.asyncio
async def test_xray_update_uses_persisted_exclusions_for_omitted_fields(sessions):
    async with sessions() as db:
        await _create(db, _plain("default"))
        await _create(db, _wireguard("owns-range", SHARED))
        xray = await _create(db, _xray_wireguard("xray-editor", PARTIAL, exclude={"fixture-tag"}))
        kept = await _modify(db, xray, _xray_wireguard("xray-editor", PARTIAL))
        assert kept.exclude_inbound_tags == {"fixture-tag"}
        with pytest.raises(HTTPException, match="overlaps") as denied:
            await _modify(db, kept, _xray_wireguard("xray-editor", PARTIAL, exclude=set()))
        assert denied.value.status_code == 400
        fresh = await db.get(CoreConfig, xray.id, populate_existing=True)
        assert fresh.revision == kept.revision and fresh.exclude_inbound_tags == {"fixture-tag"}


@pytest.mark.postgres
@pytest.mark.asyncio
@pytest.mark.parametrize("first", ["create", "modify"])
@pytest.mark.parametrize("identical", [False, True])
async def test_core_commands_serialize_before_fresh_range_check(
    postgres_engine, postgres_sessions, monkeypatch, first, identical,
):
    await _tables(postgres_engine)
    async with postgres_sessions() as seed:
        assert (await _create(seed, _plain("default"))).id == 1
        editable = await _create(seed, _xray_wireguard("editable", UNRELATED))

    held, release = asyncio.Event(), asyncio.Event()
    real_deployed = SqlWireGuardSubnetInventory.deployed

    async def hold_first(inventory, *, exclude_core_id):
        async for record in real_deployed(inventory, exclude_core_id=exclude_core_id):
            yield record
        if inventory.db is winner:
            held.set()
            await release.wait()

    monkeypatch.setattr(SqlWireGuardSubnetInventory, "deployed", hold_first)
    async with postgres_engine.connect() as winner_conn:
        await winner_conn.execute(text("SET lock_timeout = '7s'"))
        await winner_conn.commit()
        async with (
            AsyncSession(winner_conn, expire_on_commit=False) as winner,
            postgres_sessions() as other,
            postgres_sessions() as observer,
        ):
            winner_pid = await winner.scalar(text("SELECT pg_backend_pid()"))
            other_pid = await other.scalar(text("SELECT pg_backend_pid()"))

            async def submit(db, kind):
                if kind == "create":
                    return await _create(db, _wireguard("new-core", SHARED))
                return await _modify(db, editable, _xray_wireguard("editable", SHARED if identical else PARTIAL))

            head = asyncio.create_task(submit(winner, first))
            tail = None
            try:
                await _observe_while_command_is_pending(head, held.wait())
                assert await winner.scalar(text("SHOW lock_timeout")) == "3s"
                second = "modify" if first == "create" else "create"
                tail = asyncio.create_task(submit(other, second))
                await _observe_while_command_is_pending(tail, wait_for_lock(observer, other_pid, winner_pid))
            finally:
                release.set()
                results = await asyncio.wait_for(asyncio.gather(
                    *(task for task in (head, tail) if task is not None), return_exceptions=True,
                ), timeout=12)
            assert not isinstance(results[0], BaseException), repr(results[0])
            assert await winner.scalar(text("SHOW lock_timeout")) == "7s"
            if identical:
                assert not isinstance(results[1], BaseException), repr(results[1])
            else:
                loser = results[1]
                assert isinstance(loser, HTTPException) and loser.status_code == 400
                assert "overlaps" in loser.detail
                assert not other.in_transaction()

    async with postgres_sessions() as db:
        names = await _names(db)
        row = await db.get(CoreConfig, editable.id)
        assert ("new-core" in names) == (identical or first == "create")
        assert row.revision == (2 if identical or first == "modify" else 1)


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_shorter_postgres_timeout_is_respected_and_conflict_rolls_back(postgres_engine, postgres_sessions):
    await _tables(postgres_engine)
    async with postgres_sessions() as holder, postgres_engine.connect() as connection:
        await _create(holder, _plain("default"))
        await holder.execute(select(CoreConfig.id).where(CoreConfig.id == 1).with_for_update())
        await connection.execute(text("SET lock_timeout = '100ms'"))
        await connection.commit()
        async with AsyncSession(connection, expire_on_commit=False) as writer:
            with pytest.raises(HTTPException, match="inventory is busy") as denied:
                await _create(writer, _wireguard("timed-out", SHARED))
            assert denied.value.status_code == 409
            assert not writer.in_transaction()
            assert await writer.scalar(text("SHOW lock_timeout")) == "100ms"
            assert await _names(writer) == {"default"}
        await holder.rollback()


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_nondefault_postgres_snapshot_fails_closed_without_changing_isolation(postgres_engine, postgres_sessions):
    await _tables(postgres_engine)
    async with postgres_sessions() as seed:
        await _create(seed, _plain("default"))
    async with postgres_engine.connect() as connection:
        await connection.execution_options(isolation_level="REPEATABLE READ")
        async with AsyncSession(connection, expire_on_commit=False) as writer:
            assert await _names(writer) == {"default"}
            with pytest.raises(HTTPException, match="inventory is busy") as denied:
                await _create(writer, _wireguard("snapshot-denied", SHARED))
            assert denied.value.status_code == 409
            assert not writer.in_transaction()
            assert await connection.get_isolation_level() == "REPEATABLE READ"
            assert await _names(writer) == {"default"}


@pytest.mark.asyncio
async def test_mysql_adapter_reads_current_inventory_after_locking_protected_owner():
    class Trace:
        def __init__(self):
            self.queries = []

        def get_bind(self):
            return SimpleNamespace(dialect=mysql.dialect())

        async def scalar(self, query):
            self.queries.append(str(query.compile(dialect=mysql.dialect())))
            return 1

        async def execute(self, query):
            self.queries.append(str(query.compile(dialect=mysql.dialect())))
            return []

        async def scalars(self, query):
            self.queries.append(str(query.compile(dialect=mysql.dialect())))
            return SimpleNamespace(all=list)

    trace = Trace()
    assert [row async for row in SqlWireGuardSubnetInventory(trace).deployed(exclude_core_id=2)] == []
    anchor, native, inventory = trace.queries
    assert native.endswith("LOCK IN SHARE MODE")
    assert "SELECT core_configs.id" in anchor and anchor.endswith("FOR UPDATE")
    assert "core_configs.id !=" in inventory and "ORDER BY core_configs.id" in inventory
    assert inventory.endswith("LOCK IN SHARE MODE")
