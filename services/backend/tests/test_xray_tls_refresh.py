"""Verify certificate revisions, queue acknowledgements and retries without nodes or a CA."""

import asyncio
from contextlib import suppress
from datetime import UTC, datetime, timedelta

import pytest
import pytest_asyncio
from alembic import command
from alembic.config import Config
from cryptography.fernet import Fernet
from sqlalchemy import create_engine, insert, inspect, select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base, begin_immediate_if_sqlite
from app.db.models import node_agent_xray_desired as desired
from app.db.tls import tls_presets
from app.db.xray_tls_refresh import xray_tls_refresh_pending as pending
from app.routers import tls_presets as routes
from app.routers.node_registry import create_classic_node
from app.tls_material.adapters.refresh import certificate_refresh
from app.tls_material.adapters.xray import validate_references
from app.xray_resources.adapters import queue_xray_refresh
from app.xray_tls_refresh.adapters import SqlTlsRefresh, due_nodes
from tests.test_tls_preset_postgres import wait_for_lock
from tests.test_tls_presets import make_pair
from tests.tls_config_fixture import tls_config

NOW = datetime(2031, 1, 1, tzinfo=UTC)
CONFIG = {"inbounds": [], "outbounds": []}
LEDGER = pending.name


@pytest.fixture(autouse=True)
def vault(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())


async def _tables(engine):
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


@pytest_asyncio.fixture
async def sessions(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'xray-tls-fixture.db'}")
    try:
        await _tables(engine)
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()


async def _preset(db, name="certificate"):
    cert, key = make_pair()
    result = await routes.create_tls_preset(routes.CertificateInput(name=name, certificate=cert, private_key=key), db=db)
    return result["id"]


async def _node(db, *, state, action, preset=None):
    node = (await create_classic_node(db=db))["node_uuid"]
    await db.execute(insert(desired).values(
        node_uuid=node, generation=4, applied_generation=3, image_version="local-fixture",
        action=action, config=tls_config(preset) if preset else CONFIG, runtime_status=state, updated_at=NOW,
    ))
    await db.commit()
    return node


async def _rotate(db, preset, *, token=None):
    certificate, private_key = make_pair()
    body = routes.CertificateRotation(certificate=certificate, private_key=private_key)
    if token is not None:
        return await routes.webhook_certificate_update(preset, body, authorization=f"Bearer {token}", db=db)
    manual = routes.ManualCertificateRotation(certificate=certificate, private_key=private_key)
    return await routes.rotate_certificate(preset, manual, db=db)


async def _state(db, node):
    row = (await db.execute(select(desired).where(desired.c.node_uuid == node))).one()
    return row.generation, row.action, row.runtime_status, row.config


async def _mark_running(db, node):
    await db.execute(update(desired).where(desired.c.node_uuid == node).values(runtime_status="running"))
    await db.commit()


async def _retry(db, node, now=NOW):
    await begin_immediate_if_sqlite(db)
    queued = await certificate_refresh(db).retry(node, now)
    await db.commit()
    return queued


@pytest.mark.asyncio
async def test_rotation_persists_pending_and_lost_cas_without_counting_them_as_queued(sessions, monkeypatch):
    original_queue = SqlTlsRefresh.queue
    async with sessions() as db:
        preset = await _preset(db)
        lost = await _node(db, state="running", action="deploy", preset=preset)
        busy = await _node(db, state="pending", action="restart", preset=preset)
        stopped = await _node(db, state="pending", action="stop", preset=preset)
        active = await _node(db, state="running", action="deploy", preset=preset)
        token = (await routes.rotate_webhook_token(preset, db=db))["token"]

        async def lose_once(store, node, target):
            return False if node == lost else await original_queue(store, node, target)

        with monkeypatch.context() as inject:
            inject.setattr(SqlTlsRefresh, "queue", lose_once)
            report = await _rotate(db, preset, token=token)
        assert (report["revision"], report["bound_agent_count"],
                report["agent_count"], report["deferred_agent_count"]) == (2, 4, 1, 2)

    # A fresh transaction sees both intents, and the explicit operations are not overwritten.
    async with sessions() as db:
        assert set(await due_nodes(db, NOW)) == {lost, busy}
        assert await _state(db, busy) == (4, "restart", "pending", tls_config(preset))
        assert await _state(db, stopped) == (4, "stop", "pending", tls_config(preset))
        assert await _state(db, active) == (5, "reconfigure", "pending", tls_config(preset))
        assert not await _retry(db, busy)
        assert await _retry(db, lost)
        await _mark_running(db, busy)
        later = NOW + timedelta(minutes=10)
        assert await _retry(db, busy, later)
        assert not await _retry(db, busy, later)
        assert await _state(db, busy) == (5, "reconfigure", "pending", tls_config(preset))
        assert await _state(db, lost) == (5, "reconfigure", "pending", tls_config(preset))
        assert await _state(db, stopped) == (4, "stop", "pending", tls_config(preset))
        assert not await due_nodes(db, later)


@pytest.mark.asyncio
async def test_mark_error_rolls_back_certificate_node_generation_and_ledger(sessions, monkeypatch):
    original_mark = SqlTlsRefresh.mark
    async with sessions() as db:
        preset = await _preset(db)
        nodes = sorted([await _node(db, state="running", action="deploy", preset=preset) for _ in range(2)])
        await db.execute(update(desired).where(desired.c.node_uuid == nodes[1]).values(
            runtime_status="pending", action="restart",
        ))
        await db.commit()

        async def fail_after_mark(store, node, identifier, due):
            await original_mark(store, node, identifier, due)
            raise RuntimeError("synthetic write interruption")

        with monkeypatch.context() as inject:
            inject.setattr(SqlTlsRefresh, "mark", fail_after_mark)
            with pytest.raises(RuntimeError, match="write interruption"):
                await _rotate(db, preset)

    async with sessions() as db:
        assert await db.scalar(select(tls_presets.c.revision)) == 1
        assert await _state(db, nodes[0]) == (4, "deploy", "running", tls_config(preset))
        assert await _state(db, nodes[1]) == (4, "restart", "pending", tls_config(preset))
        assert not await due_nodes(db, NOW)


@pytest.mark.asyncio
async def test_unbound_intent_does_not_refresh_a_different_certificate(sessions):
    async with sessions() as db:
        rotated, other = await _preset(db, "rotated"), await _preset(db, "other")
        node = await _node(db, state="pending", action="deploy", preset=rotated)
        report = await _rotate(db, rotated)
        assert (report["bound_agent_count"], report["agent_count"], report["deferred_agent_count"]) == (1, 0, 1)
        await db.execute(update(desired).where(desired.c.node_uuid == node).values(config=tls_config(other)))
        await _mark_running(db, node)
    async with sessions() as db:
        assert not await _retry(db, node)
        assert await _state(db, node) == (4, "deploy", "running", tls_config(other))
        assert not await due_nodes(db, NOW)


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_rotation_waits_for_new_binding_and_two_workers_enqueue_once(postgres_engine, postgres_sessions):
    await _tables(postgres_engine)
    async with postgres_sessions() as writer, postgres_sessions() as binding, postgres_sessions() as observer:
        preset = await _preset(writer)
        node = await _node(writer, state="running", action="deploy")
        await validate_references(binding, tls_config(preset))
        writer_pid = await writer.scalar(text("SELECT pg_backend_pid()"))
        binding_pid = await binding.scalar(text("SELECT pg_backend_pid()"))
        task = asyncio.create_task(_rotate(writer, preset))
        try:
            await wait_for_lock(observer, writer_pid, binding_pid)
            await binding.execute(update(desired).where(desired.c.node_uuid == node).values(config=tls_config(preset)))
            assert await queue_xray_refresh(binding, node, expected_generation=4)
            await binding.commit()
            result = await asyncio.wait_for(task, timeout=5)
        finally:
            if not task.done():
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task
        assert (result["agent_count"], result["bound_agent_count"], result["deferred_agent_count"]) == (0, 1, 1)
        assert await _state(writer, node) == (5, "reconfigure", "pending", tls_config(preset))
        await _mark_running(writer, node)

    async def worker():
        async with postgres_sessions() as db:
            return await _retry(db, node)

    assert sorted(await asyncio.wait_for(asyncio.gather(worker(), worker()), timeout=5)) == [False, True]
    async with postgres_sessions() as db:
        assert await _state(db, node) == (6, "reconfigure", "pending", tls_config(preset))
        assert not await due_nodes(db, NOW)


def test_sqlite_additive_upgrade_and_scoped_downgrade_preserve_existing_rows(tmp_path):
    db_path = tmp_path / "tls-migration.sqlite"
    url = f"sqlite:///{db_path}"
    engine = create_engine(url)
    try:
        with engine.begin() as conn:
            conn.execute(text("CREATE TABLE preexisting (id INTEGER PRIMARY KEY, label VARCHAR(20))"))
            conn.execute(text("INSERT INTO preexisting VALUES (1, 'keep')"))

        config = Config("alembic.ini")
        config.set_main_option("sqlalchemy.url", url.replace("sqlite:", "sqlite+aiosqlite:"))
        command.stamp(config, "d67e4cbf903a")
        command.upgrade(config, "e4ab9fc21d76")
        with engine.connect() as conn:
            ledger = inspect(conn)
            assert set(ledger.get_pk_constraint(LEDGER)["constrained_columns"]) == {"node_uuid", "preset_id"}
            assert {column["name"] for column in ledger.get_columns(LEDGER)} == {
                "node_uuid", "preset_id", "attempts", "next_attempt_at",
            }
            assert conn.scalar(text("SELECT alembic_version.version_num FROM alembic_version")) == "e4ab9fc21d76"
            assert conn.scalar(text("SELECT count(*) FROM xray_tls_refresh_pending")) == 0

        command.downgrade(config, "d67e4cbf903a")
        with engine.connect() as conn:
            assert not inspect(conn).has_table(LEDGER)
            assert conn.scalar(text("SELECT label FROM preexisting WHERE id = 1")) == "keep"
            assert conn.scalar(text("SELECT alembic_version.version_num FROM alembic_version")) == "d67e4cbf903a"
    finally:
        engine.dispose()
