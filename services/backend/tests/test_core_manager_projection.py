import asyncio
import json
from types import SimpleNamespace

import pytest
import pytest_asyncio
from sqlalchemy import delete, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import app.core_runtime.adapters.registry as manager_module
from app.core_runtime.adapters.registry import CoreManager
from app.db.models import CoreConfig, CoreType
from app.nats.message import MessageTopic


def xray_config(tag):
    return {
        "inbounds": [{"tag": tag, "port": 18211, "protocol": "vless", "settings": {"decryption": "none"}}],
        "outbounds": [{"tag": "DIRECT", "protocol": "freedom"}],
    }


def update_notice(core_id, tag):
    return {"action": "update", "core": {
        "id": core_id, "type": CoreType.xray, "config": xray_config(tag),
        "exclude_inbound_tags": [], "fallbacks_inbound_tags": [],
    }}


@pytest_asyncio.fixture
async def projection_sessions(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'projection.sqlite').as_posix()}")
    async with engine.begin() as conn:
        await conn.run_sync(CoreConfig.__table__.create)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(manager_module, "GetDB", sessions)
    monkeypatch.setattr(manager_module.router, "register_handler", lambda *_: None)
    try:
        yield sessions
    finally:
        await engine.dispose()


async def add_core(sessions, core_id, tag):
    async with sessions.begin() as db:
        core = CoreConfig(name=tag, config=xray_config(tag))
        core.id = core_id
        db.add(core)


async def start_manager(sessions):
    manager = CoreManager()
    async with sessions() as db:
        await manager.initialize(db)
    return manager


@pytest.mark.asyncio
async def test_delayed_local_and_duplicate_broker_updates_are_invalidation_only(projection_sessions, monkeypatch):
    await add_core(projection_sessions, 7, "original")
    publisher = await start_manager(projection_sessions)
    consumer = await start_manager(projection_sessions)
    recorded = []
    reads = []
    get_one = manager_module.get_core_config_by_id

    async def read_one(db, core_id):
        reads.append(core_id)
        return await get_one(db, core_id)

    async def record(topic, message):
        recorded.append((topic, message))

    async def no_full_scan(*_):
        pytest.fail("an ID-bearing invalidation must not scan all Core rows")

    monkeypatch.setattr(manager_module, "get_core_config_by_id", read_one)
    monkeypatch.setattr(manager_module, "get_core_configs", no_full_scan)
    monkeypatch.setattr(manager_module.router, "publish", record)
    monkeypatch.setattr(publisher, "_publish_updates", True)
    async with projection_sessions() as db:
        old_row = await db.get(CoreConfig, 7)
    stale_compiled = publisher.validate_core(old_row.config)
    async with projection_sessions.begin() as db:
        await db.execute(update(CoreConfig).where(CoreConfig.id == 7).values(
            config=xray_config("current"), revision=2,
        ))

    await publisher.update_core(old_row, stale_compiled)
    assert await publisher.get_inbounds() == ["current"]
    assert recorded == [(MessageTopic.CORE, update_notice(7, "current"))]
    for event in (recorded[0][1], update_notice(7, "original"), update_notice(7, "original")):
        await consumer._handle_core_message(event)
        assert await consumer.get_inbounds() == ["current"]
        assert set(await consumer.get_inbounds_by_tag()) == {"current"}
    assert reads == [7, 7, 7, 7]
    assert len(recorded) == 1


@pytest.mark.asyncio
async def test_stale_notices_cannot_resurrect_a_deleted_core_or_remove_reused_id(projection_sessions, monkeypatch):
    await add_core(projection_sessions, 5, "retired")
    manager = await start_manager(projection_sessions)
    recorded = []

    async def record(topic, message):
        recorded.append((topic, message))

    monkeypatch.setattr(manager_module.router, "publish", record)
    monkeypatch.setattr(manager, "_publish_updates", True)
    remove = {"action": "remove", "core_id": 5}

    async with projection_sessions.begin() as db:
        await db.execute(delete(CoreConfig).where(CoreConfig.id == 5))
    await manager.remove_core(5)
    assert recorded == [(MessageTopic.CORE, remove)]
    for notice in (remove, update_notice(5, "retired")):
        await manager._handle_core_message(notice)
        assert await manager.get_cores([5]) == {}
        assert await manager.get_inbounds() == []

    await add_core(projection_sessions, 5, "replacement")
    await manager._handle_core_message(update_notice(5, "replacement"))
    await manager._handle_core_message(remove)
    assert await manager.get_inbounds() == ["replacement"]
    await manager.remove_core(5)
    assert await manager.get_inbounds() == ["replacement"]
    assert recorded[-1] == (MessageTopic.CORE, update_notice(5, "replacement"))


@pytest.mark.asyncio
async def test_startup_ignores_stale_jetstream_snapshot_and_legacy_hint_reloads_db(projection_sessions, monkeypatch):
    await add_core(projection_sessions, 8, "database")
    manager = CoreManager()
    cached = manager.validate_core(xray_config("obsolete"))
    reads = []

    async def read_kv(key):
        reads.append(key)
        return SimpleNamespace(value=json.dumps({
            "cores": {"9": cached.to_json()}, "inbounds": ["obsolete"],
            "inbounds_by_tag": cached.inbounds_by_tag,
        }).encode())

    # Upgrade cannot use an old publisher's existing cached projection as authority.
    monkeypatch.setattr(manager, "_kv", SimpleNamespace(get=read_kv), raising=False)
    async with projection_sessions() as db:
        await manager.initialize(db)
    assert reads == []
    assert set(await manager.get_cores()) == {8}
    assert await manager.get_inbounds() == ["database"]

    async with projection_sessions.begin() as db:
        await db.execute(delete(CoreConfig).where(CoreConfig.id == 8))
    await manager._handle_core_message({"action": "update"})
    assert await manager.get_cores() == {}
    assert reads == []


@pytest.mark.asyncio
async def test_primary_read_and_install_cannot_complete_out_of_order(projection_sessions, monkeypatch):
    def row(tag):
        return CoreConfig(name=tag, config=xray_config(tag))

    old = row("earlier_snapshot")
    old.id = 7
    fresh = row("later_snapshot")
    fresh.id = 7
    fresh.revision = 2
    manager = CoreManager()
    entered_first = asyncio.Event()
    release_first = asyncio.Event()
    requested_second = asyncio.Event()
    reads = []

    async def read(_, core_id):
        reads.append(core_id)
        if len(reads) == 1:
            entered_first.set()
            await release_first.wait()
            return old
        return fresh

    async def later():
        requested_second.set()
        await manager._handle_core_message(update_notice(7, "later_snapshot"))

    monkeypatch.setattr(manager_module, "get_core_config_by_id", read)
    async with asyncio.timeout(3), asyncio.TaskGroup() as group:
        group.create_task(manager._handle_core_message(update_notice(7, "earlier_snapshot")))
        await entered_first.wait()
        group.create_task(later())
        await requested_second.wait()
        assert reads == [7]
        release_first.set()
    assert reads == [7, 7]
    assert await manager.get_inbounds() == ["later_snapshot"]


@pytest.mark.asyncio
async def test_exact_core_lookup_never_substitutes_default_projection(projection_sessions):
    await add_core(projection_sessions, 1, "default-profile")
    await add_core(projection_sessions, 21, "requested-profile")
    manager = await start_manager(projection_sessions)

    default = await manager.get_core(1)
    requested = await manager.get_core(21)
    assert default is not None and "default-profile" in default.inbounds
    assert requested is not None and "requested-profile" in requested.inbounds
    assert await manager.get_core(20) is None
