"""Verify saved-node controller confirmation through checked plan ports."""

import asyncio
import time
from datetime import UTC, datetime
from unittest.mock import create_autospec
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import insert, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_apply.application import CheckedApply
from app.blazecore_apply.domain import ApplyConflict, RevisionKey
from app.blazecore_apply.ports import PlanStore, ProfileStore
from app.core_configs_catalog.adapters import editor as catalog
from app.db.base import Base, get_db
from app.db.models import blazecore_apply_plans, node_agent_registrations
from app.models.admin import AdminDetails, AdminRoleData
from app.routers.authentication import get_current
from app.routers.saved_core_configs import router


def test_confirmation_replay_precedes_disruption_and_fresh_confirmation_never_writes():
    async def run():
        plans = create_autospec(PlanStore, instance=True)
        apply = CheckedApply(plans, create_autospec(ProfileStore, instance=True), clock=lambda: 1000,
                             new_operation=lambda: "unused", allowed_errors=set())
        key = RevisionKey("n", "cfg", 4, 8, 3)
        plans.replayable.return_value = {"generation": 4, "profile_revision": 8, "status": "queued"}
        assert await apply.before_assignment(key, "op", False) == {"generation": 4, "revision": 9, "status": "pending"}
        plans.replayable.assert_awaited_once_with(key, "op")
        plans.lookup.assert_not_awaited()
        plans.replayable.return_value = None
        plans.lookup.return_value = {"status": "ready", "expires": 1100, "receipt": {"disruptive": True}}
        with pytest.raises(ApplyConflict, match="Confirm possible connection interruption"):
            await apply.before_assignment(key, "op", False)
        assert await apply.before_assignment(key, "op", True) is None
        plans.lookup.return_value["receipt"] = {"disruptive": False}
        assert await apply.before_assignment(key, "op", False) is None
        plans.lookup.return_value["expires"] = 900
        with pytest.raises(ApplyConflict, match="expired"):
            await apply.before_assignment(key, "op", False)
        plans.queue.assert_not_awaited()
        plans.lock_ready.assert_not_awaited()

    asyncio.run(run())


def test_http_applies_only_after_ack_and_replays_accepted_exact_operation(tmp_path, monkeypatch):
    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'confirmation.db'}")
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        app = FastAPI()
        app.include_router(router)
        reader = AdminDetails(username="reader", role=AdminRoleData(permissions={"cores": {"read": True}}))
        owner = AdminDetails(username="owner", role=AdminRoleData(is_owner=True))
        actor = reader
        node, config, operation = (str(uuid4()) for _ in range(3))
        writer_calls = []
        response = {"generation": 4, "revision": 9, "status": "pending"}

        async def db_override():
            async with sessions() as db:
                yield db

        async def simulated_existing_assignment(db, node_id, config_id, **kwargs):
            writer_calls.append((node_id, config_id, kwargs))
            await db.execute(update(blazecore_apply_plans).where(
                blazecore_apply_plans.c.operation_id == operation,
            ).values(status="queued"))
            await db.commit()
            return response

        app.dependency_overrides[get_db] = db_override
        app.dependency_overrides[get_current] = lambda: actor
        monkeypatch.setattr(catalog, "apply_saved_configuration", simulated_existing_assignment)
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            async with sessions() as db:
                await db.execute(insert(node_agent_registrations).values(
                    node_uuid=node, secret_hash="synthetic-not-a-token", display_name="fixture",
                    agent_version="test", status="approved", capabilities=[], created_at=datetime.now(UTC),
                ))
                await db.execute(insert(blazecore_apply_plans).values(
                    node_uuid=node, operation_id=operation, config_id=config, config_revision=3,
                    generation=4, profile_revision=8, expires=int(time.time()) + 600,
                    status="ready", receipt={"disruptive": True},
                ))
                await db.commit()
            url = f"/api/core-configurations/blazecore/{config}/assign"
            body = {"node_uuid": node, "expected_generation": 4, "expected_profile_revision": 8,
                    "expected_config_revision": 3, "operation_id": operation}
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture") as http:
                assert (await http.put(url, json=body)).status_code == 403
                actor = owner
                denied = await http.put(url, json=body)
                assert denied.status_code == 409 and denied.json()["detail"] == "Confirm possible connection interruption"
                assert writer_calls == []
                confirmed = await http.put(url, json={**body, "confirm_disruption": True})
                assert confirmed.status_code == 200 and confirmed.json() == response
                retry = await http.put(url, json=body)
                assert retry.status_code == 200 and retry.json() == response
                wrong = await http.put(url, json={**body, "expected_generation": 5})
                assert wrong.status_code == 409
                assert len(writer_calls) == 1
        finally:
            await engine.dispose()

    asyncio.run(exercise())
