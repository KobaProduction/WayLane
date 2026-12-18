"""Operator-triggered Node-only releases and WSS reconnects stay UUID-scoped."""
import asyncio
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base
from app.db.models import node_agent_operations, node_agent_registrations, node_agent_registry_settings
from app.models.node_operations import NodeOperationInput, NodeOperationReport
from app.models.node_registry import RegistryDefault, RegistryDelete, RegistryUpdate
from app.node_binary_transport import adapters as control
from app.node_oci_settings.adapters import transport_registry
from app.node_oci_settings.domain.images import GHCR_NODE_REPOSITORY, valid_pinned_image, valid_repository
from app.routers.node_lifecycle_http import queue_node_operation
from app.routers.node_oci_settings_http import (
    delete_node_registry,
    public_registry_list,
    save_node_registry,
    select_default_registry,
)
from app.routers.node_registry import (
    create_classic_node,
    get_node_lifecycle_operation,
    require_node_operation_permission,
    trigger_node_lifecycle_operation,
)

IMAGE = "ghcr.io/kobaproduction/waylane-node@sha256:" + "a" * 64


@pytest.mark.parametrize("use_custom_registry", [False, True])
def test_node_operator_release_and_rollback_status_over_binary_wss(tmp_path, monkeypatch, use_custom_registry):
    image = IMAGE
    if use_custom_registry:
        image = "registry.example.com:5000/waylane/node@sha256:" + "b" * 64
        from cryptography.fernet import Fernet
        monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    async def run():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/operation.db")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        monkeypatch.setattr(control, "SessionLocal", factory)
        try:
            async with factory() as db:
                node = await create_classic_node(db=db, _=object())
                uid = UUID(node["node_uuid"])
                if use_custom_registry:
                    await save_node_registry(db, uid, RegistryUpdate(
                        repository="registry.example.com:5000/waylane/node",
                        username="qa-reader", password="synthetic-password"))
                await db.execute(update(node_agent_registrations).where(
                    node_agent_registrations.c.node_uuid == str(uid)
                ).values(last_seen_at=datetime.now(UTC),
                         capabilities=["xray.protobuf.binary", "node.release.v1", "node.reconnect.v1"]))
                await db.commit()
                queued = await trigger_node_lifecycle_operation(
                    uid, NodeOperationInput(action="update", image=image, expected_generation=0), db=db, _=object())
                assert queued["status"] == "pending" and queued["generation"] == 1
                assert queued["image"] == image
                with pytest.raises(HTTPException) as duplicate:
                    await trigger_node_lifecycle_operation(uid, NodeOperationInput(
                        action="reconnect", expected_generation=1), db=db, _=object())
                assert duplicate.value.status_code == 409
                await db.rollback()
                private = await get_node_lifecycle_operation(uid, db=db, _=object())
                assert private["status"] == "pending"
                assert "secret" not in str(private).lower()
                session = control.AgentBinarySession(str(uid), node["node_token"])
                await session.receive(control.new_message("hello", str(uid)))
                assert (await session.outgoing.get()).kind == "hello_ack"
                await session.receive(control.new_message("telemetry", str(uid), payload={
                    "node_version": "0.1.0", "node_image": "waylane-node-seed:bootstrap",
                    "capabilities": ["xray.protobuf.binary", "node.release.v1", "node.reconnect.v1"],
                }))
                await session.push_desired()
                frame = await session.outgoing.get()
                assert frame.kind == "node_action"
                assert frame.operation == "update" and frame.core_id == "node/runtime"
                assert frame.payload.fields["image"].string_value == image
                if use_custom_registry:
                    assert frame.payload.fields["repository"].string_value == "registry.example.com:5000/waylane/node"
                    assert frame.payload.fields["username"].string_value == "qa-reader"
                    assert frame.payload.fields["password"].string_value == "synthetic-password"
                operation = queued["operation_id"]
                await session.receive(control.new_message("node_action_report", str(uid), core_id="node/runtime",
                    generation=1, payload={"operation_id":operation,"image":image,"previous_image":"waylane-node-seed:bootstrap",
                                           "status":"running","phase":"awaiting_wss","progress":85}))
                async with factory() as inspect:
                    state = (await inspect.execute(select(node_agent_operations))).mappings().one()
                    assert state["status"] == "running" and state["progress"] == 85
                await session.receive(control.new_message("node_action_report", str(uid), core_id="node/runtime",
                    generation=0, payload={"operation_id":operation,"image":image,"previous_image":"waylane-node-seed:bootstrap",
                                           "status":"rolled_back","phase":"rollback","progress":100,"error_code":"wss_ready_timeout"}))
                async with factory() as inspect:
                    state = (await inspect.execute(select(node_agent_operations))).mappings().one()
                    assert state["status"] == "rolled_back" and state["error_code"] == "wss_ready_timeout"
                await session.receive(control.new_message("node_action_report", str(uid), core_id="node/runtime",
                    generation=1, payload={"operation_id":operation,"image":image,"status":"succeeded",
                                           "phase":"completed","progress":100}))
                async with factory() as inspect:
                    state = (await inspect.execute(select(node_agent_operations))).mappings().one()
                    assert state["status"] == "rolled_back"  # terminal state is immutable
                await session.close()
        finally:
            await engine.dispose()
    asyncio.run(run())


def test_manual_wss_reconnect_requires_new_authenticated_hello(tmp_path, monkeypatch):
    async def run():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/reconnect.db")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        monkeypatch.setattr(control, "SessionLocal", factory)
        try:
            async with factory() as db:
                node = await create_classic_node(db=db, _=object())
                uid = UUID(node["node_uuid"])
                await db.execute(update(node_agent_registrations).where(
                    node_agent_registrations.c.node_uuid == str(uid)
                ).values(last_seen_at=datetime.now(UTC),capabilities=["node.reconnect.v1"]))
                await db.commit()
                queued = await queue_node_operation(db, uid, NodeOperationInput(
                    action="reconnect", expected_generation=0))
                first = control.AgentBinarySession(str(uid), node["node_token"])
                await first.receive(control.new_message("hello", str(uid)))
                await first.outgoing.get()
                await first.receive(control.new_message("telemetry", str(uid), payload={
                    "node_version": "0.1.0", "capabilities":["node.reconnect.v1"]}))
                await first.push_desired()
                command = await first.outgoing.get()
                assert command.kind == "node_action" and command.operation == "reconnect"
                await first.receive(control.new_message("node_action_report", str(uid), core_id="node/runtime",
                    generation=1, payload={"operation_id":queued["operation_id"],
                                           "status":"running", "phase":"reconnecting", "progress":50}))
                async with factory() as inspect:
                    state = (await inspect.execute(select(node_agent_operations))).mappings().one()
                    assert state["status"] == "running"
                await first.close()
                second = control.AgentBinarySession(str(uid),node["node_token"])
                await second.receive(control.new_message("hello",str(uid)))
                await second.outgoing.get()
                async with factory() as inspect:
                    state = (await inspect.execute(select(node_agent_operations))).mappings().one()
                    assert state["status"] == "succeeded" and state["progress"] == 100
                await second.close()
        finally:
            await engine.dispose()
    asyncio.run(run())


def test_operator_input_rejects_mutable_images_and_untrusted_errors():
    for image in ("ghcr.io/kobaproduction/waylane-node:latest", "ubuntu:latest", "", "https://evil"):
        with pytest.raises(ValidationError):
            NodeOperationInput(action="update", image=image, expected_generation=0)
    with pytest.raises(ValidationError):
        NodeOperationInput(action="restart", expected_generation=0)
    with pytest.raises(ValidationError):
        NodeOperationReport(operation_id=uuid4(), status="running", phase="shell",
                            progress=10, error_code="unexpected command text")


def test_stale_release_expiration_unblocks_explicit_operator_retry(tmp_path):
    from datetime import timedelta
    async def run():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/stale-operation.db")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with factory() as db:
                node = await create_classic_node(db=db, _=object())
                uid = UUID(node["node_uuid"])
                await db.execute(update(node_agent_registrations).where(
                    node_agent_registrations.c.node_uuid == str(uid)
                ).values(last_seen_at=datetime.now(UTC), capabilities=["node.release.v1", "node.reconnect.v1"]))
                await db.commit()
                await queue_node_operation(db, uid, NodeOperationInput(
                    action="update", image=IMAGE, expected_generation=0))
                await db.execute(update(node_agent_operations).where(
                    node_agent_operations.c.node_uuid == str(uid)
                ).values(created_at=datetime.now(UTC) - timedelta(minutes=11)))
                await db.commit()
                expired = await get_node_lifecycle_operation(uid, db=db, _=object())
                assert expired["status"] == "failed"
                assert expired["error_code"] == "node_report_timeout"
                renewed = await queue_node_operation(db, uid, NodeOperationInput(
                    action="reconnect", expected_generation=1))
                assert renewed["generation"] == 2 and renewed["status"] == "pending"
        finally:
            await engine.dispose()
    asyncio.run(run())



CUSTOM_REPO = "registry.example.com:5000/waylane/node"
CUSTOM_IMAGE = CUSTOM_REPO + "@sha256:" + "b" * 64


def test_node_scoped_registry_crud_and_encrypted_credentials(tmp_path, monkeypatch):
    from cryptography.fernet import Fernet
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def run():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/node-registry-settings.db")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with factory() as db:
                first = UUID((await create_classic_node(db=db, _=object()))["node_uuid"])
                second = UUID((await create_classic_node(db=db, _=object()))["node_uuid"])
                assert [r["repository"] for r in (await public_registry_list(db, first))["registries"]] == [GHCR_NODE_REPOSITORY]
                result = await save_node_registry(db, first, RegistryUpdate(
                    repository=CUSTOM_REPO, username="reader", password="synthetic-secret"))
                custom = next(r for r in result["registries"] if r["repository"] == CUSTOM_REPO)
                assert custom["has_credentials"] and custom["username"] == "reader"
                assert "synthetic-secret" not in str(result)
                record = await db.scalar(select(node_agent_registry_settings.c.encrypted_password).where(
                    node_agent_registry_settings.c.node_uuid == str(first)))
                assert record and "synthetic-secret" not in record
                assert (await public_registry_list(db, second))["registries"] == [
                    {"repository": GHCR_NODE_REPOSITORY, "username": "", "has_credentials": False, "credential_scope": "none", "official": True, "is_default": True}]
                credentials = await transport_registry(db, str(first), CUSTOM_IMAGE)
                assert credentials == {"repository": CUSTOM_REPO, "username": "reader", "password": "synthetic-secret"}
                with pytest.raises(ValueError):
                    await transport_registry(db, str(second), CUSTOM_IMAGE)
                updated = await save_node_registry(db, first, RegistryUpdate(repository=CUSTOM_REPO, username="reader"))
                assert next(r for r in updated["registries"] if r["repository"] == CUSTOM_REPO)["has_credentials"]
                set_result = await select_default_registry(db, first, RegistryDefault(repository=CUSTOM_REPO))
                assert set_result["default_repository"] == CUSTOM_REPO
                assert (await public_registry_list(db, second))["default_repository"] == GHCR_NODE_REPOSITORY
                for node_uuid in (first, second):
                    await db.execute(update(node_agent_registrations).where(
                        node_agent_registrations.c.node_uuid == str(node_uuid)
                    ).values(last_seen_at=datetime.now(UTC), capabilities=["node.release.v1"]))
                await db.commit()
                with pytest.raises(HTTPException) as cross_node:
                    await queue_node_operation(db, second, NodeOperationInput(
                        action="update", image=CUSTOM_IMAGE, expected_generation=0))
                assert cross_node.value.status_code == 422
                await db.rollback()
                queued = await queue_node_operation(db, first, NodeOperationInput(
                    action="update", image=CUSTOM_IMAGE, expected_generation=0))
                assert queued["image"] == CUSTOM_IMAGE
                with pytest.raises(HTTPException) as active_edit:
                    await save_node_registry(db, first, RegistryUpdate(repository=CUSTOM_REPO,
                        username="reader", password="rotated"))
                assert active_edit.value.status_code == 409
                await db.rollback()
                with pytest.raises(HTTPException) as active_delete:
                    await delete_node_registry(db, first, RegistryDelete(repository=CUSTOM_REPO))
                assert active_delete.value.status_code == 409
                await db.rollback()
                await db.execute(update(node_agent_operations).where(
                    node_agent_operations.c.node_uuid == str(first)).values(status="failed"))
                await db.commit()
                deleted = await delete_node_registry(db, first, RegistryDelete(repository=CUSTOM_REPO))
                assert deleted["default_repository"] == GHCR_NODE_REPOSITORY
                with pytest.raises(ValueError):
                    await transport_registry(db, str(first), CUSTOM_IMAGE)
        finally:
            await engine.dispose()
    asyncio.run(run())


def test_registry_format_rejects_external_urls_mutable_tags_and_unsafe_names():
    assert valid_pinned_image(IMAGE) and valid_pinned_image(CUSTOM_IMAGE)
    for candidate in ("https://example.com/waylane/node", "unqualified/node",
                      "registry.example.com/../node", "registry.example.com//node",
                      "registry.example.com/node:latest", "registry.example.com/" + "x" * 60):
        assert not valid_repository(candidate)
        with pytest.raises(ValidationError):
            RegistryUpdate(repository=candidate)
    for invalid_username in ("reader\nuser", "reader\ruser", "reader\x00user"):
        with pytest.raises(ValidationError):
            RegistryUpdate(repository=CUSTOM_REPO, username=invalid_username)
    for invalid_password in ("secret\nsecret", "secret\x00secret"):
        with pytest.raises(ValidationError):
            RegistryUpdate(repository=CUSTOM_REPO, username="reader", password=invalid_password)
    for invalid in (CUSTOM_REPO + ":latest", CUSTOM_REPO + "@sha256:" + "A" * 64,
                    "https://" + CUSTOM_IMAGE):
        assert not valid_pinned_image(invalid)
        with pytest.raises(ValidationError):
            NodeOperationInput(action="update", image=invalid, expected_generation=0)


@pytest.mark.asyncio
@pytest.mark.parametrize(("action", "permission"), [("reconnect", "reconnect"), ("update", "update")])
async def test_lifecycle_actions_use_distinct_existing_role_permissions(monkeypatch, action, permission):
    from app.routers import node_registry

    calls = []

    def authorize(resource, requested):
        calls.append((resource, requested))

        async def allowed(admin):
            return admin

        return allowed

    monkeypatch.setattr(node_registry, "require_permission", authorize)
    actor = object()
    request = NodeOperationInput(action=action, expected_generation=0, image=IMAGE if action == "update" else None)
    assert await require_node_operation_permission(request, actor) is actor
    assert calls == [("nodes", permission)]
