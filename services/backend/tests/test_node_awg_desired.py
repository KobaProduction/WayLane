"""Retired AWG transport compatibility cannot dispatch or modify the archived state."""

import hashlib
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import insert, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base
from app.db.models import node_agent_awg_desired, node_agent_events, node_agent_registrations
from app.node_binary_transport import adapters as control
from tests.node_registry_fixture import node_http

RETIRED_CAPABILITIES = ["awg.protobuf.binary", "awg.peer.endpoint.v1"]


@pytest.mark.asyncio
async def test_retired_awg_operator_routes_are_not_served(tmp_path):
    async with node_http(tmp_path) as client:
        path = f"/api/node-registry/nodes/{uuid4()}/awg"
        assert (await client.get(path)).status_code == 404
        assert (await client.put(path, json={"action": "stop"})).status_code == 404


async def seed_archive(sessions, node, secret):
    async with sessions() as db:
        await db.execute(insert(node_agent_registrations).values(
            node_uuid=node, secret_hash=hashlib.sha256(secret.encode()).hexdigest(),
            display_name="synthetic", agent_version="fixture", status="approved",
            capabilities=RETIRED_CAPABILITIES, created_at=datetime.now(UTC),
        ))
        await db.execute(insert(node_agent_awg_desired).values(
            node_uuid=node, generation=2, applied_generation=1, action="deploy", runtime_status="pending",
            config={"synthetic_archive": True}, updated_at=datetime.now(UTC),
        ))
        await db.commit()


@pytest.mark.asyncio
async def test_old_awg_report_stays_connected_and_cannot_replay_or_write(tmp_path, monkeypatch):
    node = str(uuid4())
    secret = f"wl_node_{node}_synthetic_only"
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'archived-awg.db'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(control, "SessionLocal", sessions)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        await seed_archive(sessions, node, secret)
        session = control.AgentBinarySession(node, secret)
        await check_archived_session(session, node)
        async with sessions() as db:
            row = (await db.execute(select(node_agent_awg_desired))).mappings().one()
            assert (row["generation"], row["applied_generation"], row["runtime_status"], row["reported_at"]) == (
                2, 1, "pending", None,
            )
            assert row["config"] == {"synthetic_archive": True}
            assert not (await db.execute(select(node_agent_events).where(
                node_agent_events.c.core_id == "awg/default",
            ))).first()
    finally:
        await engine.dispose()


async def check_archived_session(session, node):
    await session.receive(control.new_message("hello", node))
    hello = await session.outgoing.get()
    assert hello.kind == "hello_ack"
    await session.receive(control.new_message(
        "telemetry", node, payload={"node_version": "fixture", "capabilities": RETIRED_CAPABILITIES},
    ))
    await session.push_desired()
    assert session.outgoing.empty()
    await session.receive(control.new_message("result", node, core_id="awg/default", generation=2, status="running"))
    result = await session.outgoing.get()
    assert (result.kind, result.core_id, result.status) == ("ack", "awg/default", "stale")
    await session.receive(control.new_message("ping", node))
    assert (await session.outgoing.get()).kind == "pong"
    await session.close()
