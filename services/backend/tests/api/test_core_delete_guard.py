import asyncio
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import delete, select

from app.db.models import CoreConfig, node_agent_registrations, node_agent_xray_desired
from tests.api import TestSession, client
from tests.api.helpers import auth_headers, unique_name


@pytest.fixture
def assigned_core_profiles(access_token):
    node_id = str(uuid4())

    async def create_rows() -> list[int]:
        async with TestSession() as session:
            rows = [
                CoreConfig(name=unique_name("delete_guard"), config={"inbounds": [], "outbounds": []})
                for _ in range(3)
            ]
            session.add_all(rows)
            await session.flush()
            now = datetime.now(UTC)
            await session.execute(
                node_agent_registrations.insert().values(
                    node_uuid=node_id, secret_hash="0" * 64, display_name="Local fixture (no agent)",
                    status="active", agent_version="fixture", capabilities={}, created_at=now,
                )
            )
            await session.execute(
                node_agent_xray_desired.insert().values(
                    node_uuid=node_id, generation=4, action="deploy", image_version="fixture",
                    source_core_id=rows[1].id, config=rows[1].config, updated_at=now,
                )
            )
            await session.commit()
            return [row.id for row in rows]

    ids = asyncio.run(create_rows())
    try:
        # Keep the first Core out of the selected set even if it is the default Core.
        yield ids[1:], node_id
    finally:
        async def delete_rows():
            async with TestSession() as session:
                await session.execute(delete(node_agent_xray_desired).where(node_agent_xray_desired.c.node_uuid == node_id))
                await session.execute(delete(node_agent_registrations).where(node_agent_registrations.c.node_uuid == node_id))
                await session.execute(delete(CoreConfig).where(CoreConfig.id.in_(ids)))
                await session.commit()

        asyncio.run(delete_rows())


def _snapshot(ids: list[int], node_id: str):
    async def read_rows():
        async with TestSession() as session:
            profiles = (await session.execute(
                select(CoreConfig.id, CoreConfig.revision).where(CoreConfig.id.in_(ids)).order_by(CoreConfig.id)
            )).all()
            desired = (await session.execute(
                select(node_agent_xray_desired).where(node_agent_xray_desired.c.node_uuid == node_id)
            )).mappings().one()
            return list(profiles), dict(desired)

    return asyncio.run(read_rows())


def test_persisted_autonomous_assignment_blocks_single_and_entire_bulk_delete(
    access_token, assigned_core_profiles
):
    ids, node_id = assigned_core_profiles
    bound, unbound = ids
    headers = auth_headers(access_token)
    before = _snapshot(ids, node_id)

    response = client.delete(f"/api/core/{bound}", headers=headers)
    assert response.status_code == 409, response.text
    assert response.json()["detail"] == "Core is assigned to an autonomous Node; apply another profile first"
    assert _snapshot(ids, node_id) == before

    response = client.post("/api/cores/bulk/delete", json={"ids": [unbound, bound]}, headers=headers)
    assert response.status_code == 409, response.text
    assert response.json()["detail"] == "Core is assigned to an autonomous Node; apply another profile first"
    assert _snapshot(ids, node_id) == before

    response = client.post(
        "/api/cores/bulk/delete", json={"ids": [bound, max(ids) + 10_000_000]}, headers=headers
    )
    assert response.status_code == 404, response.text
    assert response.json()["detail"] == "Core not found"
    assert _snapshot(ids, node_id) == before


def test_default_protection_and_bulk_error_priority_preserve_entire_selection(
    access_token, assigned_core_profiles
):
    ids, node_id = assigned_core_profiles
    bound, unbound = ids
    headers = auth_headers(access_token)
    selected = [1, bound, unbound]
    before = _snapshot(selected, node_id)
    assert {row.id for row in before[0]} == set(selected)

    response = client.delete("/api/core/1", headers=headers)
    assert response.status_code == 403, response.text
    assert response.json()["detail"] == "Cannot delete default core config"
    assert _snapshot(selected, node_id) == before

    response = client.post("/api/cores/bulk/delete", json={"ids": selected}, headers=headers)
    assert response.status_code == 403, response.text
    assert response.json()["detail"] == "Cannot delete default core config"
    assert _snapshot(selected, node_id) == before

    response = client.post(
        "/api/cores/bulk/delete", json={"ids": [*selected, max(ids) + 10_000_000]}, headers=headers,
    )
    assert response.status_code == 404, response.text
    assert response.json()["detail"] == "Core not found"
    assert _snapshot(selected, node_id) == before
