"""Prove the preset/Core transaction contract with isolated, independent sessions."""

import asyncio
from collections.abc import Awaitable, Callable
from copy import deepcopy
from unittest.mock import AsyncMock, Mock

import pytest
import pytest_asyncio
from cryptography.fernet import Fernet
from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

from app.core_preset_management.adapters import SqlCorePresetBindingStore
from app.core_preset_management.application import CorePresetBindings
from app.core_preset_management.domain import BindingRequest, PresetInUseByNode
from app.db.base import Base
from app.db.crud.core import CoreRevisionConflict, lock_core_config_for_projection, modify_core_config
from app.db.editor_history import snapshot, versions
from app.db.models import CoreConfig, CoreType, node_agent_registrations, node_agent_xray_desired
from app.models.core import CoreCreate
from app.routers import core_presets as presets_http
from app.routers.core_presets import BindingInput, PresetInput
from app.routers.node_registry import create_classic_node
from app.routers.node_xray_http import sql_profile_guard
from app.routers.node_xray_resources import editor_core_json, node_facing_editor_core_json
from app.xray_control.adapters import SQLControlState, SQLProfileGuard
from app.xray_control.application import XrayControl
from app.xray_control.domain import Deploy
from tests.test_node_editor_core_deploy import local_socks

ROUTING_TAG = "__routing__"
ROUTING = {"rules": [{"type": "field", "network": "tcp,udp", "outboundTag": "direct"}]}


async def _no_refresh(*_args):
    return None


@pytest.fixture(autouse=True)
def vault(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    monkeypatch.setattr(presets_http, "_refresh_core", _no_refresh)


@pytest_asyncio.fixture
async def sqlite_engine(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'preset-projection.db'}")
    try:
        yield engine
    finally:
        await engine.dispose()


async def _seed(engine: AsyncEngine) -> tuple[async_sessionmaker, int, str, str]:
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with sessions() as db:
        core = CoreConfig(name="Local preset QA", type=CoreType.xray, config=local_socks())
        db.add(core)
        await db.commit()
        preset = await presets_http.create_preset(
            PresetInput(name="routing QA", kind="routing", data={"routing": ROUTING}), db=db, _=None,
        )
        node = await create_classic_node(db=db, _=object())
        await db.execute(
            update(node_agent_registrations).where(node_agent_registrations.c.node_uuid == node["node_uuid"])
            .values(capabilities=["xray.protobuf.binary"])
        )
        await db.commit()
        return sessions, core.id, preset["id"], node["node_uuid"]


@pytest.mark.asyncio
async def test_binding_and_replacement_use_the_editor_revision_and_history(sqlite_engine):
    sessions, core_id, preset, _ = await _seed(sqlite_engine)
    async with sessions() as db:
        before = await db.get(CoreConfig, core_id)
        original = deepcopy(before.config)
        stale_edit = CoreCreate(
            name="Draft opened before the preset", config=original, expected_revision=before.revision,
        )

    async with sessions() as db:
        await presets_http.bind_preset(BindingInput(
            core_id=core_id, preset_id=preset, inbound_tag=ROUTING_TAG,
        ), db=db, _=None)
        current = await db.get(CoreConfig, core_id)
        assert current.revision == 2
        bound = deepcopy(current.config)
        assert bound["routing"]["waylanePresetId"] == preset

    async with sessions() as db:
        with pytest.raises(CoreRevisionConflict):
            await modify_core_config(db, await db.get(CoreConfig, core_id), stale_edit)
        await presets_http.replace_preset(preset, PresetInput(
            name="routing QA", kind="routing", expected_revision=1,
            data={"routing": {"rules": [{"type": "field", "network": "tcp", "outboundTag": "direct"}]}},
        ), db=db, _=None)

    async with sessions() as db:
        current = await db.get(CoreConfig, core_id)
        document = f"xray:{core_id}"
        assert current.revision == 3 and current.config["routing"]["rules"][0]["network"] == "tcp"
        assert [row["revision"] for row in await versions(db, document)] == [2, 1]
        assert (await snapshot(db, document, 1))["config"] == original
        assert (await snapshot(db, document, 2))["config"] == bound


@pytest.mark.asyncio
async def test_insert_conflict_is_http_409_without_another_core_revision(sqlite_engine, monkeypatch):
    sessions, core_id, preset, _ = await _seed(sqlite_engine)
    binding = BindingInput(core_id=core_id, preset_id=preset, inbound_tag=ROUTING_TAG)
    async with sessions() as db:
        await presets_http.bind_preset(binding, db=db, _=None)
        with monkeypatch.context() as inject:
            inject.setattr(SqlCorePresetBindingStore, "lookup_binding", AsyncMock(return_value=None))
            with pytest.raises(HTTPException) as error:
                await presets_http.bind_preset(binding, db=db, _=None)
        assert error.value.status_code == 409
        assert not db.in_transaction()
        assert (await db.get(CoreConfig, core_id)).revision == 2
        assert [row["revision"] for row in await versions(db, f"xray:{core_id}")] == [1]


@pytest.mark.asyncio
@pytest.mark.parametrize(("shared", "clause"), [(True, "FOR SHARE"), (False, "FOR UPDATE")])
async def test_source_lock_is_postgresql_shared_or_exclusive_and_reloads_identity_map(shared, clause):
    db = Mock()
    db.execute = AsyncMock(return_value=Mock())
    await lock_core_config_for_projection(db, 7, shared=shared)
    statement = db.execute.await_args.args[0]
    assert str(statement.compile(dialect=postgresql.dialect())).endswith(clause)
    assert statement.get_execution_options()["populate_existing"] is True


class _Hold:
    def __init__(self):
        self.started = asyncio.Event()
        self.release = asyncio.Event()

    async def once(self):
        self.started.set()
        await self.release.wait()


class _HeldBinding(SqlCorePresetBindingStore):
    def __init__(self, db, hold: _Hold):
        super().__init__(db, _no_refresh)
        self.hold = hold

    async def lock_core_target(self, core_id):
        core = await super().lock_core_target(core_id)
        await self.hold.once()
        return core


class _HeldSavedProfile(SQLProfileGuard):
    def __init__(self, db, hold: _Hold):
        super().__init__(db, _validate_image_for_test, read_saved=editor_core_json, hydrate_saved=node_facing_editor_core_json)
        self.hold = hold

    async def saved(self, request):
        profile = await super().saved(request)
        await self.hold.once()
        return profile


def _validate_image_for_test(image, _config):
    return image


async def _concurrent_order(
    first: Callable[[], Awaitable[object]], second: Callable[[], Awaitable[object]], hold: _Hold,
) -> tuple[object, object]:
    contender = None
    winner = asyncio.create_task(first())
    try:
        await asyncio.wait_for(hold.started.wait(), timeout=6)
        contender = asyncio.create_task(second())
        done, _ = await asyncio.wait({contender}, timeout=0.15)
        assert not done, "the second writer must wait for the first command's lock"
    finally:
        hold.release.set()
        operations = [winner] if contender is None else [winner, contender]
        results = await asyncio.wait_for(asyncio.gather(*operations, return_exceptions=True), timeout=8)
    return results[0], results[1]


async def _exercise_order(engine: AsyncEngine, *, preset_first: bool) -> None:
    sessions, core_id, preset, node = await _seed(engine)
    hold = _Hold()
    async with sessions() as binding_db, sessions() as deploy_db:
        binding = _HeldBinding(binding_db, hold) if preset_first else SqlCorePresetBindingStore(binding_db, _no_refresh)
        profiles = (
            sql_profile_guard(deploy_db, _validate_image_for_test)
            if preset_first else _HeldSavedProfile(deploy_db, hold)
        )
        controls = XrayControl(SQLControlState(deploy_db), profiles, "local-test")

        async def bind():
            return await CorePresetBindings(binding).bind(BindingRequest(core_id, preset, ROUTING_TAG))

        async def assign():
            return await controls.deploy(Deploy(node, core_id, 0, None))

        if preset_first:
            bound, deployed = await _concurrent_order(bind, assign, hold)
            assert not isinstance(bound, BaseException), repr(bound)
            assert not isinstance(deployed, BaseException), repr(deployed)
        else:
            deployed, blocked = await _concurrent_order(assign, bind, hold)
            assert not isinstance(deployed, BaseException), repr(deployed)
            assert isinstance(blocked, PresetInUseByNode), repr(blocked)

    async with sessions() as db:
        core = await db.get(CoreConfig, core_id)
        desired = (await db.execute(select(node_agent_xray_desired))).mappings().one()
        assert desired["source_core_id"] == core_id
        assert desired["generation"] == 1
        assert desired["config"] == core.config  # Never queue the pre-lock source snapshot.
        if preset_first:
            assert core.revision == 2
            assert core.config["routing"]["waylanePresetId"] == preset
            assert [row["revision"] for row in await versions(db, f"xray:{core_id}")] == [1]
        else:
            assert core.revision == 1
            assert core.config == local_socks()
            assert await versions(db, f"xray:{core_id}") == []


@pytest.mark.asyncio
@pytest.mark.parametrize("preset_first", [True, False])
async def test_sqlite_preset_and_saved_node_deploy_are_serialized(sqlite_engine, preset_first):
    await _exercise_order(sqlite_engine, preset_first=preset_first)


@pytest.mark.postgres
@pytest.mark.asyncio
@pytest.mark.parametrize("preset_first", [True, False])
async def test_postgres_preset_and_saved_node_deploy_are_serialized(postgres_engine, preset_first):
    await _exercise_order(postgres_engine, preset_first=preset_first)
