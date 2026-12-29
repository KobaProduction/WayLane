"""Node observations and the scoped operator view use the same subscription identity."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import insert, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core_runtime.adapters import connections
from app.core_runtime.domain.connection_history import observed, visible
from app.db.base import Base
from app.db.models import Subscription, node_agent_registrations
from app.node_binary_transport import adapters as binary
from app.node_enrollment.adapters import SQLRegistry
from app.routers import node_connections_http as http
from tests.database import isolated_engine
from tests.support.admins import seed_admin


@pytest.mark.asyncio
async def test_stream_revocation_stops_before_another_snapshot(monkeypatch):
    monkeypatch.setattr(http, "_snapshot", AsyncMock(side_effect=HTTPException(status_code=403)))
    feed = http._events(None, None, str(uuid4()), "blazecore", 2)
    assert '"status":"denied"' in await anext(feed)
    with pytest.raises(StopAsyncIteration):
        await anext(feed)


def test_scoped_updates_and_retention():
    active = {"subscription": "sub", "inbound": "shared", "sessions": 1}
    initial = observed({}, [active], [], 1000)
    changed = observed(initial, [{**active, "sessions": 2}], [], 1005)
    assert [row["event"] for row in changed["history"]] == ["changed", "online"]
    assert visible(changed, {"sub"}, 2000)["history"] == []
    busy = observed({}, [{**active, "subscription": str(i)} for i in range(250)], [], 1010)
    assert len(busy["online"]) == 250
    assert len(busy["history"]) == 200


def test_history_distinguishes_silence_from_disconnect_and_deduplicates_access():
    row = {"subscription": "one", "ip": "192.0.2.1"}
    event = {**row, "event": "accepted", "at": 1000, "time": "unique"}
    first = observed({}, [row], [event], 1000)
    next_sample = observed(first, [row], [event], 1005)
    assert len(next_sample["history"]) == 2
    assert visible(next_sample, {"one"}, 1030)["online"] is None
    assert visible(next_sample, set(), 1005)["history"] == []
    assert observed(next_sample, [], [], 1010)["history"][0]["event"] == "offline"
    assert len(observed(next_sample, [], [], 1030)["history"]) == 2


@pytest.mark.asyncio
async def test_core_frames_are_negotiated_validated_and_scoped(monkeypatch):
    node = str(uuid4())
    uid = str(uuid4())
    monkeypatch.setattr(connections, "notify_node", AsyncMock())
    monkeypatch.setattr(connections.panel_cache, "client", None)
    session = binary.AgentBinarySession(node, "fake")
    row = {"subscription": uid, "inbound": "vless", "sessions": 2}
    message = binary.new_message("core_connections", node, core_id=binary.BLAZE_CORE_ID,
                                 generation=4, payload={"online": [row]})
    with pytest.raises(ValueError):
        await session._receive_connections(message)
    session._session_capabilities.add(connections.CAPABILITY)
    await session._handler(message.kind)(message)
    data = await connections.latest(connections.cache_key(node, "blazecore", 4))
    assert data["online"] == [row]
    assert not await connections.latest(connections.cache_key(node, "blazecore", 5))
    with pytest.raises(ValidationError):
        await connections.receive(node, "blazecore", 4, {"online": [{**row, "ip": "192.0.2.1"}]})
    await connections.receive(node, "xray", 5, {"online": [], "access": []})
    assert (await connections.latest(connections.cache_key(node, "xray", 5)))["online"] == []


@pytest.mark.asyncio
async def test_generation_and_owner_filter(tmp_path, monkeypatch):
    engine = isolated_engine()
    node, first, second = str(uuid4()), uuid4(), uuid4()
    now = datetime.now(UTC)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine)() as db:
            await SQLRegistry(db).insert_classic(node, "fake", "demo", now)
            await db.execute(update(node_agent_registrations).values(status="approved", capabilities=[connections.CAPABILITY]))
            await db.execute(insert(http.TABLES["xray"]).values(node_uuid=node, generation=2, applied_generation=2,
                             action="start", runtime_status="running", reported_at=now, image_version="1.0", updated_at=now))
            assert await http._source(db, node, "xray", 2) == "ready"
            assert await http._source(db, node, "xray", 1) == "inactive"
            owner = await seed_admin(db, "owner")
            other = await seed_admin(db, "other")
            db.add_all([Subscription(uuid=first, admin_id=owner.id), Subscription(uuid=second, admin_id=other.id)])
            await db.flush()
            monkeypatch.setattr(http, "is_scope_all", lambda *_: False)
            data = {"online": [{"subscription": str(first)}], "history": [{"subscription": str(second)}]}
            actor = SimpleNamespace(is_owner=False, id=owner.id)
            assert set(await http._scope(db, actor, data)) == {str(first)}
    finally:
        await engine.dispose()


def test_missing_online_sample_does_not_disconnect_or_extend_freshness():
    row = {"subscription": "one", "ip": "192.0.2.1"}
    first = observed({}, [row], [], 1000)
    missing = observed(first, None, [], 1005)
    assert visible(missing, {"one"}, 1010)["online"] == [row]
    assert observed(missing, [row], [], 1010)["history"] == first["history"]
    empty = observed(missing, [], [], 1010)
    assert empty["history"][0]["event"] == "offline"
    assert visible(empty, {"one"}, 1010)["online"] == []
    expired = visible(observed(missing, None, [], 1019), {"one"}, 1021)
    assert expired["fresh"] and expired["online"] is None
    assert not visible(missing, {"one"}, 1026)["fresh"]
