"""Actual accounting PUTs: preserve each other and roll back cursor changes on failure."""

from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event, insert, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base, get_db
from app.db.models import (
    Settings,
    node_agent_blazecore_usage,
    node_agent_registrations,
    node_agent_xray_usage_cursors,
)
from app.routers.authentication import get_current
from app.routers.settings import router

_XRAY_FLAG = "xray_usage_billing_enabled"
_BLAZE_FLAG = "blazecore_usage_billing_enabled"


async def _seed_cursors(db):
    node, subject, now = str(uuid4()), uuid4(), datetime.now(UTC)
    await db.execute(insert(node_agent_registrations).values(
        node_uuid=node, secret_hash="0" * 64, display_name="fixture", status="approved",
        agent_version="fixture", capabilities=[], created_at=now,
    ))
    await db.execute(insert(node_agent_xray_usage_cursors).values(
        node_uuid=node, subscription_uuid=subject, epoch_started_at=now, observed_at=now,
        uplink=31, downlink=9, total_uplink=31, total_downlink=9, billing_ready=True,
    ))
    await db.execute(insert(node_agent_blazecore_usage).values(
        node_uuid=node, subscription_uuid=subject, epoch=str(uuid4()), generation=1,
        uplink="31", downlink="9", issued_at=now, billing_ready=True,
    ))
    await db.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize(("path", "target", "peer", "changed_flag"), [
    ("traffic-accounting", node_agent_xray_usage_cursors, node_agent_blazecore_usage, _XRAY_FLAG),
    ("blazecore-traffic-accounting", node_agent_blazecore_usage, node_agent_xray_usage_cursors, _BLAZE_FLAG),
])
async def test_accounting_put_isolates_engine_and_rolls_back_after_cursor_update(tmp_path, path, target, peer, changed_flag):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'accounting.sqlite3'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    initial = {_XRAY_FLAG: True, _BLAZE_FLAG: True, "unrelated": "keep"}
    url = "/api/settings/" + path

    async def session():
        async with sessions() as db:
            yield db

    async def check(general, *, target_ready):
        async with sessions() as db:
            assert await db.scalar(select(Settings.general)) == general
            for table, ready in ((target, target_ready), (peer, True)):
                row = (await db.execute(select(table))).mappings().one()
                assert row["billing_ready"] is ready
                assert (int(row["uplink"]), int(row["downlink"])) == (31, 9)

    def fail_after_cursor_update(_conn, cursor, statement, *_):
        if statement.lower().startswith(f"update {target.name} "):
            assert cursor.rowcount == 1
            raise RuntimeError("fixture failed after SQL invalidation")

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current] = lambda: SimpleNamespace(is_owner=True)

    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            await _seed_cursors(db)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture") as http:
            absent = await http.put(url, json={"enabled": False})
            assert absent.status_code == 503
            await check(None, target_ready=True)
            async with sessions() as db:
                db.add(Settings(webhook={}, notification_enable={}, subscription={}, hwid={}, general=initial))
                await db.commit()
            same = await http.put(url, json={"enabled": True})
            assert same.status_code == 200 and same.json() == {"enabled": True}
            await check(initial, target_ready=True)

            event.listen(engine.sync_engine, "after_cursor_execute", fail_after_cursor_update)
            try:
                with pytest.raises(RuntimeError, match="fixture failed after SQL invalidation"):
                    await http.put(url, json={"enabled": False})
            finally:
                event.remove(engine.sync_engine, "after_cursor_execute", fail_after_cursor_update)

            await check(initial, target_ready=True)
            changed = await http.put(url, json={"enabled": False})
            assert changed.status_code == 200 and changed.json() == {"enabled": False}
            await check({**initial, changed_flag: False}, target_ready=False)
    finally:
        await engine.dispose()
