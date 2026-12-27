"""Native-only BlazeCore profiles must account for confirmed managed traffic."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import insert
from sqlalchemy.ext.asyncio import create_async_engine

from app.blazecore_usage import adapters as usage
from app.db.base import Base
from app.db.models import node_agent_blazecore_profiles, node_agent_registrations

NODE_UUID = "7e5ead61-a9aa-46e6-927f-d399f99dcce0"
SUBSCRIPTION_UUID = "30a749c6-53f2-4c94-8d7c-52d9aa105aaa"
GRANT = {
    "subscription_uuid": SUBSCRIPTION_UUID,
    "credential_uuid": "aa71e24c-7c75-4da9-b9ef-30b1ef8b02e1",
    "credentials": [],
}


@pytest.mark.asyncio
@pytest.mark.parametrize(("ports", "status", "applied", "eligible"), [
    ({}, "applied", 12, True),
    ({"vless": 38401}, "applied", 12, True),
    ({}, "pending", 11, False),
    ({}, "applied", 11, False),
])
async def test_native_profile_requires_confirmed_revision_not_direct_ports(
    tmp_path, monkeypatch, ports, status, applied, eligible,
):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'blaze-usage.db'}")
    now, epoch = datetime.now(UTC), str(uuid4())
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with engine.begin() as conn:
            await conn.execute(insert(node_agent_registrations).values(
                node_uuid=NODE_UUID, secret_hash="a" * 64, display_name="qa",
                agent_version="0.1.0", status="approved", capabilities=[],
                created_at=now, last_seen_at=now,
            ))
            await conn.execute(insert(node_agent_blazecore_profiles).values(
                node_uuid=NODE_UUID, generation=5, revision=12,
                applied_revision=applied, status=status, ports=ports,
                epoch=epoch, native_generation="1", updated_at=now,
            ))
        grants = AsyncMock(return_value=[GRANT])
        monkeypatch.setattr(usage, "build_blaze_grants", grants)
        async with engine.connect() as conn:
            store = usage.SqlUsageStore(conn, NODE_UUID, 5, epoch)
            revision, admitted = await store.eligible_profile("1", now)
        if eligible:
            assert revision == 12
            assert admitted[UUID(SUBSCRIPTION_UUID)] == usage.blaze_credential_digest(GRANT)
            assert len(admitted) == 1
            assert grants.await_args.kwargs["protocols"] == set(ports)
        else:
            assert (revision, admitted) == (None, {})
            grants.assert_not_awaited()
    finally:
        await engine.dispose()
