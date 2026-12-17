"""Isolated API/WSS acceptance for the private BlazeCore pilot; no live Node."""
import asyncio
import hashlib
import importlib.util
import json
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import HTTPException
from google.protobuf.json_format import MessageToDict
from pydantic import ValidationError
from sqlalchemy import create_engine, insert, inspect, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.node_binary_transport import adapters as control
from app.db.base import Base
from app.db.models import (
    node_agent_awg_desired,
    node_agent_blazecore_desired,
    node_agent_blazecore_groups,
    node_agent_blazecore_profiles,
    node_agent_events,
    node_agent_registrations,
    node_agent_xray_desired,
    Group,
)
from app.blazecore_control.domain.release import BLAZE_CAPABILITY, BLAZE_CORE_ID, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_RELEASE_SELECTION_CAPABILITY, BLAZE_STABLE_IMAGE, blaze_pilot_config
from app.models.blazecore_release import BlazeDesiredInput
from app.routers.node_registry import get_desired_blazecore, set_desired_blazecore

# Synthetic digest used only for contract tests, not a published OCI reference.
TEST_IMAGE = "ghcr.io/arthurkoba/blazecore@sha256:" + "a" * 64


def test_blazecore_native_config_matches_shared_contract():
    fixture = Path(__file__).resolve().parents[3] / "shared/contracts/blazecore-private-socks.json"
    assert json.loads(fixture.read_text()) == blaze_pilot_config()
    managed_fixture = fixture.with_name("blazecore-managed-pilot.json")
    assert json.loads(managed_fixture.read_text()) == blaze_pilot_config(BLAZE_STABLE_IMAGE)
    assert "secret" not in managed_fixture.read_text()


def test_blazecore_rejects_mutable_images_arbitrary_config_and_invalid_generation():
    for invalid in (
        {"image": "ghcr.io/arthurkoba/blazecore:latest"},
        {"image": "ghcr.io/other/blazecore@sha256:" + "a" * 64},
        {"image": None},
        {"expected_generation": True},
        {"expected_generation": -1},
        {"expected_generation": 2**31},
        {"config": [{"address": "0.0.0.0:1080"}]},
        {"action": "reconfigure"},
        {"action": "stop"},
    ):
        with pytest.raises(ValidationError):
            BlazeDesiredInput.model_validate({
                "action": "deploy", "expected_generation": 0, "image": TEST_IMAGE, **invalid,
            })
    assert BlazeDesiredInput(action="stop", expected_generation=1).image is None
    assert BlazeDesiredInput(action="stop", expected_generation=1).preserve_configuration is False
    with pytest.raises(ValidationError):
        BlazeDesiredInput(action="stop", expected_generation=1, preserve_configuration="true")


@pytest.mark.parametrize("image", [TEST_IMAGE, BLAZE_STABLE_IMAGE])
def test_blazecore_independent_wss_capability_generation_and_results(tmp_path, monkeypatch, image):
    capabilities = [BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY]
    if image != BLAZE_STABLE_IMAGE:
        capabilities.append(BLAZE_RELEASE_SELECTION_CAPABILITY)
    async def exercise():
        node_uuid = uuid4()
        node = str(node_uuid)
        secret = f"wl_node_{node}_synthetic_only"
        engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "blaze.db"))
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        monkeypatch.setattr(control, "SessionLocal", sessions)
        try:
            async with sessions() as db:
                await db.execute(insert(node_agent_registrations).values(
                    node_uuid=node, secret_hash=hashlib.sha256(secret.encode()).hexdigest(),
                    invitation_id=None, display_name="blaze-qa", agent_version="0.1.0",
                    status="approved", capabilities=[], created_at=datetime.now(UTC),
                ))
                await db.commit()
                visible = await get_desired_blazecore(node_uuid, db=db, _=object())
                assert visible == {"configured": False, "experimental": True, "generation": 0}
                with pytest.raises(HTTPException) as denied:
                    await set_desired_blazecore(node_uuid, BlazeDesiredInput(
                        action="deploy", expected_generation=0, image=image), db=db, _=object())
                assert denied.value.status_code == 409
                await db.rollback()
                await db.execute(update(node_agent_registrations).where(
                    node_agent_registrations.c.node_uuid == node).values(capabilities=[BLAZE_CAPABILITY]))
                await db.commit()
                with pytest.raises(HTTPException) as legacy:
                    await set_desired_blazecore(node_uuid, BlazeDesiredInput(
                        action="deploy", expected_generation=0, image=image), db=db, _=object())
                assert legacy.value.status_code == 409
                await db.rollback()
                if image != BLAZE_STABLE_IMAGE:
                    await db.execute(update(node_agent_registrations).where(
                        node_agent_registrations.c.node_uuid == node).values(
                            capabilities=[BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY]))
                    await db.commit()
                    with pytest.raises(HTTPException) as outdated:
                        await set_desired_blazecore(node_uuid, BlazeDesiredInput(
                            action="deploy", expected_generation=0, image=image), db=db, _=object())
                    assert outdated.value.status_code == 409
                    await db.rollback()
                await db.execute(update(node_agent_registrations).where(
                    node_agent_registrations.c.node_uuid == node).values(capabilities=capabilities))
                await db.commit()
                queued = await set_desired_blazecore(node_uuid, BlazeDesiredInput(
                    action="deploy", expected_generation=0, image=image), db=db, _=object())
                assert queued["generation"] == 1 and queued["status"] == "pending"
                with pytest.raises(HTTPException):
                    await set_desired_blazecore(node_uuid, BlazeDesiredInput(
                        action="deploy", expected_generation=1, image=image), db=db, _=object())
                await db.rollback()

            session = control.AgentBinarySession(node, secret)
            await session.receive(control.new_message("hello", node))
            assert (await session.outgoing.get()).kind == "hello_ack"
            await session.push_desired()
            assert session.outgoing.empty(), "saved capability alone must not deliver the pilot"
            with pytest.raises(ValueError):
                await session.receive(control.new_message(
                    "result", node, core_id=BLAZE_CORE_ID, generation=1, status="running"))
            await session.receive(control.new_message("telemetry", node, payload={
                "node_version": "0.1.0", "capabilities": [BLAZE_CAPABILITY],
            }))
            await session.push_desired()
            assert session.outgoing.empty(), "legacy session must not receive managed release profile"
            await session.receive(control.new_message("telemetry", node, payload={
                "node_version": "0.1.0", "capabilities": capabilities,
            }))
            with pytest.raises(ValueError):
                await session.receive(control.new_message(
                    "result", node, core_id=BLAZE_CORE_ID, generation=1, status="running"))
            await session.push_desired()
            frame = await session.outgoing.get()
            assert frame.kind == "desired" and frame.core_id == BLAZE_CORE_ID
            assert frame.generation == 1 and frame.operation == "deploy"
            payload = MessageToDict(frame.payload, preserving_proto_field_name=True)
            assert payload["config"] == blaze_pilot_config(image) and payload["image"] == image
            assert "secret" not in str(payload)
            await session.push_desired()
            assert session.outgoing.empty(), "the same generation was delivered twice on one session"

            # A real result cannot claim an action different from the one queued.
            with pytest.raises(ValueError):
                await session.receive(control.new_message(
                    "result", node, core_id=BLAZE_CORE_ID, generation=1, status="stopped"))
            with pytest.raises(ValueError):
                await session.receive(control.new_message(
                    "result", node, core_id=BLAZE_CORE_ID, generation=1,
                    status="error", error_code="raw private runtime details"))
            await session.receive(control.new_message(
                "result", node, core_id=BLAZE_CORE_ID, generation=1, status="running"))
            assert (await session.outgoing.get()).status == "accepted"
            async with sessions() as db:
                visible = await get_desired_blazecore(node_uuid, db=db, _=object())
                assert visible["status"] == "running" and visible["applied_generation"] == 1
                assert "config" not in visible
                with pytest.raises(HTTPException):
                    await set_desired_blazecore(node_uuid, BlazeDesiredInput(
                        action="stop", expected_generation=0), db=db, _=object())
                await db.rollback()
                queued = await set_desired_blazecore(node_uuid, BlazeDesiredInput(
                    action="stop", expected_generation=1), db=db, _=object())
                assert queued["generation"] == 2
            await session.push_desired()
            stop = await session.outgoing.get()
            assert stop.core_id == BLAZE_CORE_ID and stop.operation == "stop"
            assert set(stop.payload.fields) == {"configured", "generation", "action"}
            await session.receive(control.new_message(
                "result", node, core_id=BLAZE_CORE_ID, generation=1, status="running"))
            assert (await session.outgoing.get()).status == "stale"
            await session.receive(control.new_message(
                "result", node, core_id=BLAZE_CORE_ID, generation=2, status="stopped"))
            assert (await session.outgoing.get()).status == "accepted"
            async with sessions() as db:
                row = (await db.execute(select(node_agent_blazecore_desired))).mappings().one()
                assert row["generation"] == row["applied_generation"] == 2
                assert row["runtime_status"] == "stopped"
                assert (await db.execute(select(node_agent_xray_desired))).first() is None
                assert (await db.execute(select(node_agent_awg_desired))).first() is None
                events = (await db.execute(select(node_agent_events).where(
                    node_agent_events.c.kind == "blazecore_result"))).mappings().all()
                assert {event["status"] for event in events} == {"running", "stopped"}
                assert all(event["core_id"] == BLAZE_CORE_ID for event in events)
            await session.close()
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_blazecore_migration_adds_and_removes_only_its_table(tmp_path):
    source = (Path(__file__).parents[1] / "app/db/migrations/versions" /
              "4f7c92b6d831_agent_blazecore_desired.py")
    spec = importlib.util.spec_from_file_location("blaze_migration", source)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.down_revision == "d2b7f0a6234e"
    engine = create_engine("sqlite:///" + str(tmp_path / "migration.db"))
    try:
        with engine.begin() as conn:
            conn.exec_driver_sql("CREATE TABLE node_agent_registrations (node_uuid VARCHAR(36) PRIMARY KEY)")
            conn.exec_driver_sql("CREATE TABLE preserved_xray (generation INTEGER)")
            module.op = Operations(MigrationContext.configure(conn))
            module.upgrade()
            columns = {c["name"] for c in inspect(conn).get_columns("node_agent_blazecore_desired")}
            assert columns == {c.name for c in node_agent_blazecore_desired.columns}
            module.downgrade()
            assert set(inspect(conn).get_table_names()) == {"node_agent_registrations", "preserved_xray"}
    finally:
        engine.dispose()


def test_explicit_blazecore_upgrade_preserves_encrypted_profile_and_group(tmp_path):
    """Stop and image replacement retain only protected config after explicit opt-in."""

    async def exercise():
        node = str(uuid4())
        before_image = BLAZE_STABLE_IMAGE
        next_image = TEST_IMAGE
        dbpath = tmp_path / "blaze-upgrade.db"
        engine = create_async_engine(f"sqlite+aiosqlite:///{dbpath}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        now = datetime.now(UTC)
        try:
            async with sessions() as db:
                group = Group(name="preserved-qa", inbounds=[])
                db.add(group)
                await db.flush()
                await db.execute(insert(node_agent_registrations).values(
                    node_uuid=node, secret_hash=hashlib.sha256(b"synthetic-only").hexdigest(),
                    invitation_id=None, display_name="upgrade-qa", agent_version="0.1.0",
                    status="approved", capabilities=[BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY,
                                                     BLAZE_RELEASE_SELECTION_CAPABILITY], created_at=now,
                ))
                await db.execute(insert(node_agent_blazecore_desired).values(
                    node_uuid=node, generation=3, applied_generation=3, action="deploy",
                    image=before_image, config=blaze_pilot_config(before_image),
                    runtime_status="running", updated_at=now,
                ))
                await db.execute(insert(node_agent_blazecore_profiles).values(
                    node_uuid=node, generation=3, revision=9, applied_revision=8,
                    host=None, ports={}, encrypted_native_config="opaque-native-synthetic",
                    encrypted_xhttp_publications="opaque-publication-synthetic",
                    xhttp_publications_revision=9, native_summary={"listener_count": 4},
                    status="error", last_error="profile_preflight", updated_at=now,
                ))
                await db.execute(insert(node_agent_blazecore_groups).values(
                    node_uuid=node, generation=3, group_id=group.id,
                ))
                group_id = group.id
                await db.commit()

                await set_desired_blazecore(
                    UUID(node),
                    BlazeDesiredInput(action="stop", expected_generation=3,
                                      preserve_configuration=True), db=db, _=object(),
                )
                profile = (await db.execute(select(node_agent_blazecore_profiles))).mappings().one()
                binding = (await db.execute(select(node_agent_blazecore_groups))).mappings().one()
                assert profile["generation"] == binding["generation"] == 4
                assert profile["revision"] == 9 and profile["applied_revision"] == 0
                assert profile["status"] == "pending" and profile["last_error"] is None
                assert profile["encrypted_native_config"] == "opaque-native-synthetic"
                assert profile["encrypted_xhttp_publications"] == "opaque-publication-synthetic"
                assert profile["xhttp_publications_revision"] == 9
                assert binding["group_id"] == group_id

                await db.execute(update(node_agent_blazecore_desired).where(
                    node_agent_blazecore_desired.c.node_uuid == node
                ).values(runtime_status="stopped", applied_generation=4))
                await db.commit()
                result = await set_desired_blazecore(
                    UUID(node), BlazeDesiredInput(action="deploy",
                        expected_generation=4, image=next_image, preserve_configuration=True),
                    db=db, _=object(),
                )
                assert result["generation"] == 5
                profile = (await db.execute(select(node_agent_blazecore_profiles))).mappings().one()
                binding = (await db.execute(select(node_agent_blazecore_groups))).mappings().one()
                assert profile["generation"] == binding["generation"] == 5
                assert profile["revision"] == 9 and profile["applied_revision"] == 0
                assert profile["encrypted_native_config"] == "opaque-native-synthetic"
                assert binding["group_id"] == group_id

                await set_desired_blazecore(
                    UUID(node), BlazeDesiredInput(action="stop", expected_generation=5),
                    db=db, _=object(),
                )
                assert (await db.execute(select(node_agent_blazecore_profiles))).first() is None
                assert (await db.execute(select(node_agent_blazecore_groups))).first() is None
        finally:
            await engine.dispose()

    asyncio.run(exercise())
