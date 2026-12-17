"""BlazeCore replacement is negotiated on the current WSS session, not by image name."""

import asyncio
import hashlib
import time
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException
from google.protobuf.json_format import MessageToDict
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_control.domain.release import (
    BLAZE_CAPABILITY,
    BLAZE_CORE_ID,
    BLAZE_MANAGEMENT_CAPABILITY,
    BLAZE_STABLE_IMAGE,
    blaze_pilot_config,
)
from app.blazecore_native_gate.adapters import set_native_editor
from app.blazecore_native_gate.adapters.document import (
    BLAZE_DOCUMENT_CAPABILITY,
    BLAZE_NATIVE_CAPABILITY,
    BlazeNativeEditorInput,
)
from app.blazecore_profile.domain import BLAZE_PROFILE_CAPABILITY, BLAZE_SWAP_CAPABILITY
from app.blazecore_usage.adapters import BLAZE_ACCESS_CAPABILITY, lock_running_blaze
from app.core_configs_catalog.adapters import apply_plan, editor as application, repository
from app.core_configs_catalog.adapters.document import is_document_source
from app.core_editor_draft import adapters as draft_editor
from app.db.base import Base
from app.db.models import (
    blazecore_apply_plans,
    blazecore_saved_configs,
    core_editor_history,
    node_agent_blazecore_desired,
    node_agent_blazecore_profiles,
    node_agent_registrations,
)
from app.models.blazecore_profile import BlazeProfileInput
from app.node_binary_transport import adapters as control
from app.routers.node_registry import set_blazecore_profile
from app.routers.saved_core_configs import ConfirmedApply, assign_blazecore_config

LEGACY = [
    BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY,
    BLAZE_PROFILE_CAPABILITY, BLAZE_NATIVE_CAPABILITY,
]
MODERN = [*LEGACY, BLAZE_DOCUMENT_CAPABILITY, BLAZE_SWAP_CAPABILITY]


@pytest.mark.parametrize("failure", [
    None, "downgrade", "receipt_unavailable", "profile_superseded", "legacy_active", "reported_preflight_failure",
])
def test_swap_plan_is_bound_to_runtime_and_current_session(tmp_path, monkeypatch, failure):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'swap.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        monkeypatch.setattr(control, "SessionLocal", sessions)
        node, epoch = str(uuid4()), str(uuid4())
        token = f"wl_node_{node}_synthetic"
        now = datetime.now(UTC)
        session = control.AgentBinarySession(node, token)

        async def advertise(capabilities):
            await session.receive(control.new_message(
                "telemetry", node, payload={"node_version": "fixture", "capabilities": capabilities},
            ))

        async def report(payload):
            await session.receive(control.new_message(
                "blazecore_plan_result", node, core_id=BLAZE_CORE_ID, generation=3, payload=payload,
            ))

        try:
            async with sessions() as db:
                await db.execute(insert(node_agent_registrations).values(
                    node_uuid=node, secret_hash=hashlib.sha256(token.encode()).hexdigest(),
                    invitation_id=None, display_name="swap", agent_version="test",
                    status="approved", capabilities=LEGACY, created_at=now,
                ))
                await db.execute(insert(node_agent_blazecore_desired).values(
                    node_uuid=node, generation=3, applied_generation=3, action="deploy",
                    image=BLAZE_STABLE_IMAGE, config=blaze_pilot_config(BLAZE_STABLE_IMAGE),
                    runtime_status="running", updated_at=now,
                ))
                await db.commit()
                legacy = await application.create_saved_configuration(db, "Existing legacy draft")
                old_ciphertext = await db.scalar(select(blazecore_saved_configs.c.encrypted_native_config).where(
                    blazecore_saved_configs.c.id == legacy["id"],
                ))
                document = await draft_editor.update_saved_editor_document(
                    db, "new", 1, name="Swap", inbound_changes=[{
                        "operation": "local_proxy_create", "name": "local-qa", "kind": "socks",
                        "port": 32081, "username": "fixture", "password": "private-credential",
                    }],
                )
                config_id = document["id"]
                assert document["revision"] == 2
                if failure == "legacy_active":
                    await db.execute(insert(node_agent_blazecore_profiles).values(
                        node_uuid=node, generation=3, revision=4, applied_revision=4,
                        ports={}, encrypted_native_config=old_ciphertext, source_config_id=legacy["id"],
                        source_config_revision=1, status="applied", epoch=epoch,
                        native_generation="7", updated_at=now,
                    ))
                    await db.commit()
            await session.receive(control.new_message("hello", node))
            hello = session.outgoing.get_nowait()
            assert {BLAZE_DOCUMENT_CAPABILITY, BLAZE_SWAP_CAPABILITY} <= set(
                MessageToDict(hello.payload)["server_capabilities"]
            )
            session._blaze_report = (3, SimpleNamespace(epoch=epoch), time.monotonic())
            request = SimpleNamespace(node_uuid=node, expected_generation=3,
                                      expected_profile_revision=0, expected_config_revision=2)
            if failure == "legacy_active":
                await advertise(MODERN)
                # The incumbent legacy profile has already been sent in this session.
                session._blaze_profile_sent = (3, 4, epoch)
                profile_table = node_agent_blazecore_profiles
                request.expected_profile_revision = 4
                async with sessions() as db:
                    before = (await db.execute(select(profile_table))).mappings().one()
                    blocked = []
                    assert await repository.assignment_targets(db, blocked=blocked) == []
                    assert blocked == [{
                        "node_uuid": node, "display_name": "swap", "generation": 3,
                        "profile_revision": 4, "reason": "legacyProfile",
                    }]
                    with pytest.raises(HTTPException, match="legacy BlazeCore profile") as rejected:
                        await apply_plan.prepare(db, config_id, request)
                    assert rejected.value.status_code == 409
                    assert await lock_running_blaze(db, node, 3) is not None
                    with pytest.raises(HTTPException, match="legacy BlazeCore profile") as rejected:
                        await apply_plan.consume(db, node, str(uuid4()), before, [],
                                                 config_id, 2, 3, 4)
                    assert rejected.value.status_code == 409
                    assert (await db.execute(select(profile_table))).mappings().one() == before
                    assert await db.scalar(select(blazecore_apply_plans.c.operation_id)) is None
                    assert await db.scalar(select(core_editor_history.c.document)) is None
                await session._push_blaze_profile()
                assert session.outgoing.empty()

                # A genuine unassigned public ports-only row is not mistaken for
                # native legacy content. The check sends no real traffic.
                assert not repository.legacy_profile_blocks_document_swap({
                    "ports": {"xhttp": 443}, "encrypted_native_config": None,
                    "encrypted_xhttp_publications": None, "source_config_id": None,
                    "source_config_revision": None,
                })
                return
            for capabilities in (LEGACY, [*LEGACY, BLAZE_SWAP_CAPABILITY], [*LEGACY, BLAZE_DOCUMENT_CAPABILITY]):
                await advertise(capabilities)
                async with sessions() as db:
                    with pytest.raises(HTTPException, match="unavailable or unsupported") as unsupported:
                        await apply_plan.prepare(db, config_id, request)
                    assert unsupported.value.status_code == 409
                    assert await db.scalar(select(blazecore_apply_plans.c.operation_id)) is None
                await session._push_blaze_profile()
                assert session.outgoing.empty()
            await advertise(MODERN)
            async with sessions() as db:
                legacy_request = SimpleNamespace(**{**vars(request), "expected_config_revision": 1})
                with pytest.raises(HTTPException, match="modern BlazeCore JSON v1") as unsupported:
                    await apply_plan.prepare(db, legacy["id"], legacy_request)
                assert unsupported.value.status_code == 409
                assert await db.scalar(select(blazecore_saved_configs.c.encrypted_native_config).where(
                    blazecore_saved_configs.c.id == legacy["id"],
                )) == old_ciphertext
                assert not is_document_source(old_ciphertext)
                plan = await apply_plan.prepare(db, config_id, request)
            await session._push_blaze_profile()
            check = session.outgoing.get_nowait()
            assert check.operation == "check"
            payload = MessageToDict(check.payload)
            assert payload["allow_swap"] is True
            assert payload["document"]["version"] == 1
            assert "native_entries" not in payload
            operation = plan["operation_id"]
            assert payload["operation_id"] == operation
            receipt = {"operation_id": operation, "mode": "swap", "epoch": epoch,
                       "native_generation": "7", "disruptive": False, "sections": ["inbounds"],
                       "objects": [{"section": "inbounds", "name": "local-qa", "operation": "added"}]}
            if failure == "reported_preflight_failure":
                await report({"operation_id": operation, "revision": 1, "status": "error",
                              "error_code": "profile_restart_required"})
                async with sessions() as db:
                    rejected = await apply_plan.lookup(db, config_id, operation)
                    assert rejected["status"] == "error"
                    assert rejected["error_code"] == "profile_restart_required"
                    assert await db.scalar(select(node_agent_blazecore_profiles.c.node_uuid)) is None
                await session._push_blaze_profile()
                assert session.outgoing.empty()
                return
            if failure is None:
                async with sessions() as db:
                    before_bad = (await db.execute(select(blazecore_apply_plans))).mappings().one()
                variants = [
                    {key: value for key, value in receipt.items() if key != "mode"},
                    {**receipt, "epoch": []},
                    {**receipt, "sections": 7},
                    {**receipt, "sections": [["inbounds"]]},
                    {**receipt, "disruptive": "false"},
                    {**receipt, "error_code": {}},
                    {**receipt, "error_code": "profile_restart_required"},
                    {**receipt, "objects": [{"name": "local-qa", "section": []}]},
                ]
                for broken in variants:
                    with pytest.raises(ValueError):
                        await report(broken)
                async with sessions() as db:
                    assert (await db.execute(select(blazecore_apply_plans))).mappings().one() == before_bad
                    assert await db.scalar(select(node_agent_blazecore_profiles.c.node_uuid)) is None
                assert session.outgoing.empty()
            with pytest.raises(ValueError, match="Invalid plan"):
                await report({**receipt, "mode": "patch"})
            with pytest.raises(ValueError, match="Invalid plan"):
                await report({**receipt, "native_generation": str(2**64)})
            await report(receipt)
            async with sessions() as db:
                ready = await apply_plan.lookup(db, config_id, operation)
                assert ready["status"] == "ready" and ready["mode"] == "swap"
                assert ready["objects"] == receipt["objects"] and ready["sections"] == receipt["sections"]
                assert "private-credential" not in str(ready)
            if failure is None:
                # The locked check must reject stale confirmation even if the
                # client still has the previous ready receipt cached.
                async with sessions.begin() as db:
                    await db.execute(update(blazecore_apply_plans).where(
                        blazecore_apply_plans.c.node_uuid == node).values(expires=0))
                async with sessions() as db:
                    with pytest.raises(HTTPException) as expired:
                        await application.apply_saved_configuration(
                            db, node, config_id, expected_generation=3, expected_profile_revision=0,
                            expected_config_revision=2, operation_id=operation,
                        )
                    assert expired.value.status_code == 409
                async with sessions.begin() as db:
                    await db.execute(update(blazecore_apply_plans).where(
                        blazecore_apply_plans.c.node_uuid == node).values(expires=int(time.time()) + 120))

            # Pause after marking the plan queued but before writing/committing
            # the pending profile, while holding the Node lock. Two independent
            # writers must see the confirmed state after that commit.
            queued, allow_commit = asyncio.Event(), asyncio.Event()
            entered = [asyncio.Event(), asyncio.Event()]
            consume = apply_plan.consume

            async def paused_consume(*args):
                revision = await consume(*args)
                queued.set()
                await allow_commit.wait()
                return revision

            monkeypatch.setattr(apply_plan, "consume", paused_consume)

            async def confirm():
                async with sessions() as db:
                    return await application.apply_saved_configuration(
                        db, node, config_id, expected_generation=3, expected_profile_revision=0,
                        expected_config_revision=2, operation_id=operation,
                    )

            async def competing_writer(index):
                async with sessions() as db:
                    entered[index].set()
                    with pytest.raises(HTTPException) as conflict:
                        if index == 0:
                            await set_native_editor(db, node, BlazeNativeEditorInput(
                                expected_generation=3, expected_revision=1, entries=[]))
                        else:
                            await set_blazecore_profile(UUID(node), BlazeProfileInput(
                                expected_generation=3, expected_revision=1, ports={}), db, None, None)
                    assert conflict.value.status_code == 409
                    assert "already queued" in conflict.value.detail

            confirmation = asyncio.create_task(confirm())
            writers = []
            try:
                await asyncio.wait_for(queued.wait(), 5)
                writers = [asyncio.create_task(competing_writer(i)) for i in range(2)]
                await asyncio.wait_for(asyncio.gather(*(event.wait() for event in entered)), 5)
                allow_commit.set()
                assert (await asyncio.wait_for(confirmation, 5))["revision"] == 1
                await asyncio.wait_for(asyncio.gather(*writers), 5)
            finally:
                allow_commit.set()
                for task in (confirmation, *writers):
                    if not task.done():
                        task.cancel()
                await asyncio.gather(confirmation, *writers, return_exceptions=True)

            async with sessions.begin() as db:
                await db.execute(update(blazecore_apply_plans).where(
                    blazecore_apply_plans.c.node_uuid == node).values(expires=0))
                if failure == "receipt_unavailable":
                    await db.execute(update(blazecore_apply_plans).where(
                        blazecore_apply_plans.c.node_uuid == node).values(receipt={}))
                if failure == "profile_superseded":
                    await db.execute(update(node_agent_blazecore_profiles).where(
                        node_agent_blazecore_profiles.c.node_uuid == node).values(revision=2))
                assert (await apply_plan.lookup(db, config_id, operation))["status"] == "queued"
            async with sessions() as db:
                with pytest.raises(HTTPException) as overlap:
                    await apply_plan.prepare(db, config_id, request)
                assert overlap.value.status_code == 409 and "already queued" in overlap.value.detail

            if failure == "downgrade":
                await advertise(LEGACY)
            await session._push_blaze_profile()
            if failure:
                await session._push_blaze_profile()
                assert session.outgoing.empty(), "missing or stale confirmation must not cause an unbound reload"
                async with sessions() as db:
                    failed = await apply_plan.lookup(db, config_id, operation)
                    error = {
                        "receipt_unavailable": "profile_preflight", "downgrade": "profile_restart_required",
                        "profile_superseded": "stale_profile",
                    }[failure]
                    assert failed["status"] == "error" and failed["error_code"] == error
                    assert await db.scalar(select(blazecore_apply_plans.c.candidate)) is None
                return
            confirmed = MessageToDict(session.outgoing.get_nowait().payload)
            assert confirmed["expected_mode"] == "swap"
            assert confirmed["expected_epoch"] == epoch and confirmed["expected_runtime"] == "7"
            assert confirmed["operation_id"] == operation
            for reply_epoch, native in ((str(uuid4()), "8"), (epoch, "7")):
                await session.receive(control.new_message(
                    "blazecore_config_result", node, core_id=BLAZE_CORE_ID, generation=3,
                    payload={"revision": 1, "status": "applied", "epoch": reply_epoch, "native_generation": native},
                ))
                async with sessions() as db:
                    assert (await apply_plan.lookup(db, config_id, operation))["status"] == "queued"
            await session.receive(control.new_message(
                "blazecore_config_result", node, core_id=BLAZE_CORE_ID, generation=3,
                payload={"revision": 1, "status": "applied", "epoch": epoch, "native_generation": "8"},
            ))
            async with sessions() as db:
                applied = await apply_plan.lookup(db, config_id, operation)
                assert applied["status"] == "applied" and applied["mode"] == "swap"
                assert applied["epoch"] == epoch and applied["native_generation"] == "8"
            async with sessions() as db:
                replay = await assign_blazecore_config(UUID(config_id), ConfirmedApply(
                    node_uuid=UUID(node), expected_generation=3, expected_profile_revision=0,
                    expected_config_revision=2, operation_id=UUID(operation),
                ), db, None, None)
                assert replay == {"generation": 3, "revision": 1, "status": "applied"}
                assert is_document_source(await db.scalar(select(node_agent_blazecore_profiles.c.encrypted_native_config)))
        finally:
            await engine.dispose()

    asyncio.run(exercise())
