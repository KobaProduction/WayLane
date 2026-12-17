"""An editor retry/lost reply must never adopt an unrelated successful node generation."""

import asyncio
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base
from app.models.admin import AdminDetails, AdminRoleData
from app.routers.authentication import get_current
from tests.test_targeted_xray_assignment import PERMISSIONS, _app, _check_delivery, _rows, _seed


@pytest.mark.parametrize("denied", [None, "anonymous", "nodes.read", "nodes.update_core", "cores.read"])
def test_editor_receipt_is_bound_to_attempt_principal_target_revision_and_generation(
    tmp_path, monkeypatch, denied
):
    async def run():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'receipt.db'}")
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            core, node, sibling, secret = await _seed(sessions, None)
            op = str(uuid4())
            params = {"expected_generation": 4, "expected_revision": 1, "operation_id": op}
            write_url = f"/api/core/{core}/assignments/{node}/apply"
            read_url = write_url + "/receipt"
            app = _app(sessions, None)
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://local") as http:
                assert (await http.get(read_url, params=params)).json() == {"matched": False}
                ack = await http.post(write_url, params=params)
                assert ack.status_code == 200 and ack.json() == {
                    "status": "queued",
                    "queued_nodes": 1,
                    "operation_id": op,
                }
                repeated = await http.post(write_url, params=params)
                assert repeated.status_code == 409
                await _check_delivery(sessions, monkeypatch, node, sibling, secret)
                before = await _rows(sessions)
                if denied:
                    other = _app(sessions, denied)
                    app.dependency_overrides[get_current] = other.dependency_overrides[get_current]
                    reply = await http.get(read_url, params=params)
                    assert reply.status_code == (401 if denied == "anonymous" else 403)
                    return
                reply = (await http.get(read_url, params=params)).json()
                assert reply == {
                    "matched": True,
                    "operation_id": op,
                    "node_uuid": node,
                    "saved_revision": 1,
                    "source_core_id": core,
                    "generation": 5,
                    "applied_generation": 5,
                    "runtime_status": "running",
                    "action": "deploy",
                }
                for wrong in (
                    {"operation_id": str(uuid4())},
                    {"expected_generation": 5},
                    {"expected_revision": 2},
                ):
                    assert (await http.get(read_url, params={**params, **wrong})).json() == {"matched": False}
                assert (await http.get(read_url.replace(node, sibling), params=params)).json() == {
                    "matched": False
                }
                assert (
                    await http.get(read_url.replace(f"/core/{core}/", f"/core/{core + 1}/"), params=params)
                ).json() == {"matched": False}

                async def other_principal():
                    return AdminDetails(username="other", role=AdminRoleData(permissions=PERMISSIONS))

                app.dependency_overrides[get_current] = other_principal
                assert (await http.get(read_url, params=params)).json() == {"matched": False}
                assert await _rows(sessions) == before
        finally:
            await engine.dispose()

    asyncio.run(run())
