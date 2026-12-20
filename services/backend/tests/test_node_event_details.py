"""Event details belong to the exact authenticated result, never to the current desired row."""

import importlib
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base
from app.db.models import node_agent_blazecore_desired as blaze, node_agent_events as events
from app.node_core_results.adapters import SQLResultStore
from app.node_core_results.application import accept_result
from app.node_core_results.domain import CoreResult
from app.node_enrollment.adapters import SQLRegistry
from app.node_event_history.adapters import append_node_event
from app.routers.node_registry import list_node_control_events


@pytest.mark.asyncio
async def test_event_details_sqlite(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'events.db'}")
    try:
        await exercise(engine, async_sessionmaker(engine))
    finally:
        await engine.dispose()


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_event_details_postgres(postgres_engine, postgres_sessions):
    await exercise(postgres_engine, postgres_sessions)


async def exercise(engine, sessions):
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    node = str(uuid4())
    now = datetime.now(UTC)
    async with sessions() as db:
        await SQLRegistry(db).insert_classic(node, "masked", "fixture", now)
        await db.execute(insert(blaze).values(node_uuid=node, action="deploy", generation=1, applied_generation=0,
                                             runtime_status="pending", image="local", updated_at=now))
        await db.commit()
        store = SQLResultStore(db)
        failed = CoreResult(node, "blazecore", "blazecore/default", 1, "error", "blazecore_apply_failed")
        assert await accept_result(store, failed)
        await db.execute(update(blaze).where(blaze.c.node_uuid == node).values(generation=2, runtime_status="pending"))
        await db.commit()
        assert await accept_result(store, CoreResult(node, "blazecore", "blazecore/default", 2, "running", ""))
        for code in ("sensitive-content", "blazecore_apply_failed", "xray_sync_not_live"):
            await append_node_event(db, node, kind="xray_result", core_id="xray/default",
                                    status="error", generation=3, operation="sync_users", error_code=code)
        await db.commit()
        records = (await db.execute(select(events).where(events.c.node_uuid == node))).mappings().all()
        assert "sensitive-content" not in str(records)
        assert [r["error_code"] for r in records if r["core_id"] == "xray/default" and r["error_code"]] == ["xray_sync_not_live"]
        await db.execute(update(events).where(events.c.node_uuid == node, events.c.generation == 2)
                         .values(error_code="sensitive-content", operation="untrusted-operation"))
        response = await list_node_control_events(UUID(node), db=db, _=object(), limit=20)
        assert "sensitive-content" not in str(response) and "untrusted-operation" not in str(response)
        history = {event["generation"]: event for event in response["events"]}
        assert history[1]["operation"] == "deploy" and history[1]["error_code"] == failed.error
        assert history[2]["status"] == "running" and "error_code" not in history[2]


def test_upgrade_preserves_legacy_events_and_downgrade(tmp_path):
    migration = importlib.import_module("app.db.migrations.versions.51c784d01a96_node_event_reasons")
    engine = create_engine(f"sqlite:///{tmp_path / 'upgrade.db'}")
    with engine.begin() as connection:
        connection.exec_driver_sql("CREATE TABLE node_agent_events (event_uuid TEXT PRIMARY KEY, status TEXT)")
        connection.exec_driver_sql("INSERT INTO node_agent_events VALUES ('legacy','error')")
        with Operations.context(MigrationContext.configure(connection)):
            migration.upgrade()
            assert connection.exec_driver_sql("SELECT * FROM node_agent_events").one() == ("legacy", "error", None, None)
            migration.downgrade()
            assert connection.exec_driver_sql("SELECT * FROM node_agent_events").one() == ("legacy", "error")
    engine.dispose()
