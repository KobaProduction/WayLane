"""Offline regression cases for atomic, scoped administrator-role reconciliation."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from fastapi import FastAPI, HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, insert, select, update
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.admin_access.adapters import role_reconciliation, roles as sql_roles
from app.admin_access.adapters.role_refresh_intents import _scoped_nodes
from app.admin_access.application.roles import Roles
from app.admin_access.domain.roles import RoleRefreshImpact
from app.db.base import Base, get_db
from app.db.models import (
    Admin,
    AdminRole,
    AdminStatus,
    Group,
    ProxyInbound,
    Subscription,
    SubscriptionStatus,
    inbounds_groups_association,
    node_agent_registrations as registrations,
    node_agent_xray_desired as desired,
    node_agent_xray_managed_inbounds as bindings,
    subscriptions_groups_association,
)
from app.db.subscription_reconcile import (
    subscription_reconcile_deferred as deferred,
    subscription_reconcile_state as state,
)
from app.db.xray_desired import compare_write
from app.models.admin import AdminDetails, AdminRoleData
from app.models.node_operations import NodeOperationInput
from app.node_subscription_sync.adapters import (
    SqlManualSync,
    enqueue_managed_subscription_changes,
    stage_subscription_refresh,
)
from app.node_subscription_sync.application import queue_manual_sync, read_manual_sync
from app.node_subscription_sync.domain import MANUAL_SYNC_ACTION, MANUAL_SYNC_CAPABILITY, ManualSyncRequest
from app.routers.admin_role import router as admin_role_router
from app.routers.authentication import get_current
from app.routers.node_lifecycle_http import queue_node_operation
from app.subscription.adapters import delivery_runtime
from app.subscription.adapters.reconcile_intents import SqlReconcileIntents
from app.subscription.application.reconcile_intents import process_deferred_intents
from app.xray_admission_projection.adapters import inject_managed_subscriptions, managed_xray_admission

NOW = datetime(2030, 1, 1, tzinfo=UTC)
AFFECTED = tuple(str(UUID(int=index)) for index in range(1, 19))
OUTSIDE = tuple(str(UUID(int=index)) for index in range(101, 109))


@pytest_asyncio.fixture
async def sessions(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'role-refresh.db').as_posix()}")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        yield async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    finally:
        await engine.dispose()


@dataclass(frozen=True)
class RoleFixture:
    role_id: int
    active_subject: UUID
    held_subject: UUID
    limited_subject: UUID


async def _subject(db, admin_id, status, tag, *, disabled_group=False):
    subscription = Subscription(uuid=uuid4(), admin_id=admin_id, status=status, entitlement="active")
    inbound = ProxyInbound(tag=tag)
    group = Group(name=tag, inbounds=[], is_disabled=disabled_group)
    db.add_all([subscription, inbound, group])
    await db.flush()
    await db.execute(insert(inbounds_groups_association).values(group_id=group.id, inbound_id=inbound.id))
    await db.execute(insert(subscriptions_groups_association).values(groups_id=group.id, subscription_uuid=subscription.uuid))
    return subscription.uuid


async def _node(db, node, tag, *, registration="approved", action="reconfigure", runtime="running"):
    await db.execute(registrations.insert().values(
        node_uuid=node, secret_hash="synthetic-fake-hash", display_name="fixture", status=registration,
        agent_version="fixture", capabilities={}, created_at=NOW,
    ))
    await db.execute(desired.insert().values(
        node_uuid=node, generation=10, applied_generation=10, action=action,
        image_version="fixture", runtime_status=runtime, updated_at=NOW,
    ))
    if tag is not None:
        await db.execute(bindings.insert().values(node_uuid=node, inbound_tag=tag, created_at=NOW))


async def _seed_subjects(db):
    edited, other = AdminRole(name="edited-role"), AdminRole(name="other-role")
    db.add_all([edited, other])
    await db.flush()
    disabled = Admin(username="disabled", hashed_password="fixture", role_id=edited.id, status=AdminStatus.disabled)
    limited = Admin(username="limited", hashed_password="fixture", role_id=edited.id, status=AdminStatus.limited)
    outside = Admin(username="other", hashed_password="fixture", role_id=other.id, status=AdminStatus.disabled)
    db.add_all([disabled, limited, outside])
    await db.flush()
    active = await _subject(db, disabled.id, SubscriptionStatus.active, "affected-a")
    held = await _subject(db, disabled.id, SubscriptionStatus.on_hold, "affected-b", disabled_group=True)
    await _subject(db, disabled.id, SubscriptionStatus.expired, "expired")
    limited_subject = await _subject(db, limited.id, SubscriptionStatus.active, "different-status")
    await _subject(db, outside.id, SubscriptionStatus.active, "different-role")
    return RoleFixture(edited.id, active, held, limited_subject)


async def _seed_nodes(db):
    for index, node in enumerate(AFFECTED):
        tag = "affected-a" if index % 2 == 0 else "affected-b"
        if index == 0:
            await _node(db, node, tag, action="update", runtime="pending")
        else:
            await _node(db, node, tag)
    for node, tag in zip(OUTSIDE[:4], ("expired", "different-status", "different-role", "unmapped"), strict=True):
        await _node(db, node, tag)
    await _node(db, OUTSIDE[4], "affected-a", registration="pending")
    await _node(db, OUTSIDE[5], "affected-a", action="stop")
    await _node(db, OUTSIDE[6], None)
    await _node(db, OUTSIDE[7], "affected-a", runtime="error")


async def _seed(factory):
    async with factory() as db:
        role = await _seed_subjects(db)
        await _seed_nodes(db)
        await db.commit()
    return role


async def _edit(factory, role_id, **changes):
    async with factory() as db:
        return await Roles(sql_roles.SQLRoles(db)).modify(role_id, changes)


async def _queued(db):
    return set((await db.scalars(select(deferred.c.node_uuid))).all())


async def _assert_atomic_selection(factory, fixture):
    await _edit(factory, fixture.role_id, name="renamed-role")
    async with factory() as db:
        assert not await _queued(db)
        assert await db.scalar(select(state.c.requested_revision)) is None
    _, changed = await _edit(factory, fixture.role_id, disconnect_users_when_disabled=False)
    assert changed == ("disabled",)
    async with factory() as db:
        assert await _queued(db) == set(AFFECTED)
        assert await db.scalar(select(state.c.requested_revision)) == 0
        assert set((await db.scalars(select(desired.c.generation))).all()) == {10}
        assert await managed_xray_admission(db, [fixture.active_subject, fixture.held_subject], NOW) == {
            fixture.active_subject,
        }
    await _edit(factory, fixture.role_id, disconnect_users_when_disabled=True)
    async with factory() as db:
        assert await _queued(db) == set(AFFECTED)
        assert not await managed_xray_admission(db, [fixture.active_subject, fixture.held_subject], NOW)


async def _tick(factory, now=NOW):
    async with factory() as db:
        return await process_deferred_intents(SqlReconcileIntents(db), now)


async def _assert_bounded_replay(factory):
    async with factory() as db:
        await db.execute(delete(bindings).where(bindings.c.node_uuid == AFFECTED[1]))
        await db.commit()
    assert await _tick(factory) == 14  # of the first 16, one is mid-rollout and one lost its mapping
    assert await _tick(factory) == 2
    assert await _tick(factory) == 0
    async with factory() as db:
        assert await _queued(db) == {AFFECTED[0]}
        await db.execute(update(desired).where(desired.c.node_uuid == AFFECTED[0]).values(runtime_status="running"))
        await db.commit()
    assert await _tick(factory, NOW + timedelta(seconds=6)) == 1
    assert await _tick(factory, NOW + timedelta(seconds=6)) == 0
    async with factory() as db:
        assert not await _queued(db)
        versions = dict((await db.execute(select(desired.c.node_uuid, desired.c.generation))).tuples().all())
        assert {node for node, gen in versions.items() if gen == 11} == set(AFFECTED) - {AFFECTED[1]}
        assert all(versions[node] == 10 for node in (*OUTSIDE, AFFECTED[1]))
        assert not await stage_subscription_refresh(db, AFFECTED[2], 10, "reconfigure")
        assert await db.scalar(select(state.c.requested_revision)) == 0


@pytest.mark.asyncio
async def test_scoped_role_retry_is_atomic_coalesced_bounded_and_generation_fenced(sessions):
    fixture = await _seed(sessions)
    await _assert_atomic_selection(sessions, fixture)
    await _assert_bounded_replay(sessions)


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgres_role_retry_uses_the_same_ledger_without_global_fanout(postgres_engine, postgres_sessions):
    async with postgres_engine.begin() as db:
        await db.run_sync(Base.metadata.create_all)
    fixture = await _seed(postgres_sessions)
    await _assert_atomic_selection(postgres_sessions, fixture)
    await _assert_bounded_replay(postgres_sessions)


@pytest.mark.asyncio
async def test_role_policy_and_intents_both_roll_back_when_enqueue_fails(sessions, monkeypatch):
    fixture = await _seed(sessions)
    stage = sql_roles.stage_role_refresh

    async def fail_after_staging(db, impact):
        await stage(db, impact)
        assert await _queued(db) == set(AFFECTED)
        raise RuntimeError("synthetic transaction interruption")

    monkeypatch.setattr(sql_roles, "stage_role_refresh", fail_after_staging)
    with pytest.raises(RuntimeError, match="transaction interruption"):
        await _edit(sessions, fixture.role_id, disconnect_users_when_disabled=False)
    async with sessions() as db:
        assert (await db.get(AdminRole, fixture.role_id)).disconnect_users_when_disabled
        assert not await _queued(db)
        assert await db.scalar(select(state.c.requested_revision)) is None


@pytest.mark.asyncio
async def test_opposite_status_edits_coalesce_and_latest_policy_controls_admission(sessions):
    fixture = await _seed(sessions)
    await _edit(sessions, fixture.role_id, disconnect_users_when_disabled=False)
    _, statuses = await _edit(
        sessions, fixture.role_id, disconnect_users_when_disabled=True, disconnect_users_when_limited=False,
    )
    assert statuses == ("limited", "disabled")
    async with sessions() as db:
        subjects = [fixture.active_subject, fixture.held_subject, fixture.limited_subject]
        assert await managed_xray_admission(db, subjects, NOW) == {fixture.limited_subject}
        assert await _queued(db) == {*AFFECTED, OUTSIDE[1]}
        assert await db.scalar(select(state.c.requested_revision)) == 0


@pytest.mark.asyncio
async def test_after_commit_wake_logs_failed_page_and_can_replay_without_global_refresh(sessions, monkeypatch, caplog):
    fixture = await _seed(sessions)
    await _edit(sessions, fixture.role_id, disconnect_users_when_disabled=False)
    original = SqlReconcileIntents.queue
    unscoped = AsyncMock(side_effect=AssertionError("role edit must not globally enqueue Nodes"))

    async def fail_second(self, target):
        if target.node_uuid == AFFECTED[2]:
            raise RuntimeError("synthetic private retry detail")
        return await original(self, target)

    monkeypatch.setattr(delivery_runtime, "GetDB", sessions)
    monkeypatch.setattr(delivery_runtime, "nudge_subscription_reconcile", unscoped)
    monkeypatch.setattr(delivery_runtime, "reconcile_subscriptions", unscoped)
    monkeypatch.setattr(SqlReconcileIntents, "queue", fail_second)
    await role_reconciliation.wake_committed_role_refreshes()

    assert "Deferred subscription reconcile failed: RuntimeError" in caplog.text
    assert "synthetic private retry detail" not in caplog.text
    unscoped.assert_not_called()
    async with sessions() as db:
        assert await _queued(db) == set(AFFECTED)
        assert set((await db.scalars(select(desired.c.generation))).all()) == {10}

    monkeypatch.setattr(SqlReconcileIntents, "queue", original)
    assert await _tick(sessions) == 15


def test_postgres_role_scope_joins_canonical_uuid_without_selecting_secrets():
    statement = _scoped_nodes(RoleRefreshImpact(41, ("limited",)))
    compiled = statement.compile(dialect=postgresql.dialect())
    sql = str(compiled)
    assert "SELECT DISTINCT node_agent_xray_managed_inbounds.node_uuid" in sql
    assert f"{subscriptions_groups_association.name}.subscription_uuid = subscriptions.uuid" in sql
    assert "admins.role_id" in sql and "admins.status" in sql
    assert "proxy_settings" not in sql and "secret_hash" not in sql
    assert 41 in compiled.params.values()


@pytest.mark.asyncio
async def test_non_owner_role_edit_cannot_write_policy_or_queue(sessions):
    fixture = await _seed(sessions)
    app = FastAPI()
    app.include_router(admin_role_router)

    async def db_override():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = db_override
    app.dependency_overrides[get_current] = lambda: AdminDetails(
        username="synthetic-reader", role=AdminRoleData(permissions={"admin_roles": {"read": True}}),
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture") as http:
        result = await http.put(f"/api/admin-role/{fixture.role_id}", json={"disconnect_users_when_disabled": False})
    assert result.status_code == 403
    async with sessions() as db:
        assert (await db.get(AdminRole, fixture.role_id)).disconnect_users_when_disabled
        assert not await _queued(db)
        assert await db.scalar(select(state.c.requested_revision)) is None


async def _seed_manual_scope(sessions, node):
    public = {
        "inbounds": [{"tag": "affected-a", "listen": "127.0.0.1", "port": 18445,
                      "protocol": "vless", "settings": {"clients": []}}],
        "outbounds": [{"tag": "direct", "protocol": "freedom"}],
    }
    async with sessions() as db:
        fixture = await _seed_subjects(db)
        await _node(db, node, "affected-a")
        await db.execute(update(registrations).where(registrations.c.node_uuid == node).values(
            last_seen_at=NOW, capabilities=["xray.protobuf.binary", MANUAL_SYNC_CAPABILITY],
        ))
        await db.execute(update(desired).where(desired.c.node_uuid == node).values(config=public))
        await db.execute(update(AdminRole).where(AdminRole.id == fixture.role_id).values(disconnect_users_when_disabled=False))
        await db.execute(update(Subscription).where(Subscription.uuid == fixture.active_subject).values(
            proxy_settings={"vless": {"id": str(uuid4())}},
        ))
        await db.commit()
    return fixture, public


async def _revoke_after_manual_payload(sessions, node, subject, public):
    async with sessions() as db:
        queued = await queue_manual_sync(SqlManualSync(db), node, ManualSyncRequest(10, None, True), NOW)
        assert queued["generation"] == 11 and queued["status"] == "queued"
        assert not await _queued(db)
        payload = await inject_managed_subscriptions(db, node, public)
        assert [row["email"] for row in payload["inbounds"][0]["settings"]["clients"]] == [str(subject)]
        # A legacy business path wakes automatic refresh after its already committed policy change.
        await db.execute(update(Subscription).where(Subscription.uuid == subject).values(entitlement="suspended"))
        await db.commit()
        assert await enqueue_managed_subscription_changes(db) == 0
        assert await _queued(db) == {node}
        pending = (await db.execute(select(desired).where(desired.c.node_uuid == node))).mappings().one()
        assert (pending["generation"], pending["applied_generation"], pending["action"]) == (11, 10, MANUAL_SYNC_ACTION)
        assert pending["config"] == public
        assert await db.scalar(select(state.c.requested_revision)) == 0


async def _fixture_runtime_report(sessions, node, expected_status, **values):
    async with sessions() as db:
        # Synthetic desired and acknowledged Node state. No connection or runtime operations.
        await db.execute(update(desired).where(desired.c.node_uuid == node).values(reported_at=NOW, **values))
        await db.commit()
        receipt = await read_manual_sync(SqlManualSync(db), node, NOW)
        assert receipt["status"] == expected_status
        return receipt


async def _assert_deferred_preserved(sessions, node, action, generation):
    assert await _tick(sessions, NOW + timedelta(seconds=6)) == 0
    async with sessions() as db:
        assert await _queued(db) == {node}
        saved = (await db.execute(select(desired).where(desired.c.node_uuid == node))).mappings().one()
        assert (saved["generation"], saved["applied_generation"], saved["action"]) == (generation, 10, action)


async def _resume_deliberately(sessions, node, terminal_state):
    if terminal_state == "running":
        await _fixture_runtime_report(sessions, node, "applied", applied_generation=11, runtime_status="running")
        return 11
    superseded = terminal_state == "stopped"
    action, generation = ("stop", 12) if superseded else (MANUAL_SYNC_ACTION, 11)
    outcome = await _fixture_runtime_report(
        sessions, node, "unavailable" if superseded else "failed",
        action=action, generation=generation, runtime_status=terminal_state,
    )
    assert outcome["reason"] == ("runtime_unsettled" if superseded else terminal_state)
    await _assert_deferred_preserved(sessions, node, action, generation)
    await _fixture_runtime_report(sessions, node, "ready", action="restart", generation=generation + 1,
                                  applied_generation=generation + 1, runtime_status="running")
    return generation + 1


@pytest.mark.asyncio
@pytest.mark.parametrize("terminal_state", ["running", "error", "requires_restart", "stopped"])
async def test_revocation_after_manual_payload_survives_until_ack_or_explicit_recovery(sessions, terminal_state):
    node = AFFECTED[0]
    fixture, public = await _seed_manual_scope(sessions, node)
    await _revoke_after_manual_payload(sessions, node, fixture.active_subject, public)
    assert await _tick(sessions, NOW) == 0  # original manual operation still in flight
    applied = await _resume_deliberately(sessions, node, terminal_state)
    assert await _tick(sessions, NOW + timedelta(seconds=30)) == 1
    async with sessions() as db:
        final = (await db.execute(select(desired).where(desired.c.node_uuid == node))).mappings().one()
        assert (final["generation"], final["applied_generation"], final["action"]) == (applied + 1, applied, "reconfigure")
        assert final["config"] == public
        corrected = await inject_managed_subscriptions(db, node, final["config"])
        assert corrected["inbounds"][0]["settings"]["clients"] == []
        assert not await _queued(db)
        assert await db.scalar(select(state.c.requested_revision)) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["error", "requires_restart"])
async def test_role_revocation_after_failed_manual_sync_creates_only_its_scoped_retry(sessions, failure):
    node = AFFECTED[0]
    fixture, _ = await _seed_manual_scope(sessions, node)
    async with sessions() as db:
        await queue_manual_sync(SqlManualSync(db), node, ManualSyncRequest(10, None, True), NOW)
        assert not await _queued(db)
    report = await _fixture_runtime_report(sessions, node, "failed", runtime_status=failure)
    assert report["reason"] == failure
    await _edit(sessions, fixture.role_id, disconnect_users_when_disabled=True)
    await _assert_deferred_preserved(sessions, node, MANUAL_SYNC_ACTION, 11)
    async with sessions() as db:
        assert await db.scalar(select(state.c.requested_revision)) == 0
        assert not await managed_xray_admission(db, [fixture.active_subject], NOW)

@pytest.mark.asyncio
async def test_core_install_reservation_defers_only_scoped_xray_revocation(sessions):
    node = AFFECTED[0]
    fixture, public = await _seed_manual_scope(sessions, node)
    pin = "ghcr.io/xtls/xray-core@sha256:" + "a" * 64
    async with sessions() as db:
        await db.execute(update(desired).where(desired.c.node_uuid == node).values(
            release_install_operation_id=str(uuid4()), release_install_image=pin,
        ))
        await db.execute(update(registrations).where(registrations.c.node_uuid == node).values(
            capabilities=["xray.protobuf.binary", MANUAL_SYNC_CAPABILITY, "node.reconnect.v1"],
        ))
        await db.execute(update(Subscription).where(Subscription.uuid == fixture.active_subject).values(
            entitlement="suspended",
        ))
        await db.commit()
        readiness = await read_manual_sync(SqlManualSync(db), node, NOW)
        assert (readiness["status"], readiness["reason"]) == ("unavailable", "node_busy")
        assert not await compare_write(db, node, 10, {"generation": 11, "action": "stop"})
        assert await compare_write(db, node, 10, {"reported_at": NOW})
        await db.commit()
        with pytest.raises(HTTPException) as busy:
            await queue_node_operation(db, node, NodeOperationInput(action="reconnect", expected_generation=0))
        assert busy.value.status_code == 409
        await db.rollback()
        assert await enqueue_managed_subscription_changes(db) == 0
        assert await _queued(db) == {node}
    await _assert_deferred_preserved(sessions, node, "reconfigure", 10)
    async with sessions() as db:
        await db.execute(update(desired).where(desired.c.node_uuid == node).values(release_install_operation_id=None))
        await db.commit()
    assert await _tick(sessions, NOW + timedelta(seconds=30)) == 1
    async with sessions() as db:
        final = (await db.execute(select(desired).where(desired.c.node_uuid == node))).mappings().one()
        assert (final["generation"], final["applied_generation"], final["release_install_image"]) == (11, 10, pin)
        corrected = await inject_managed_subscriptions(db, node, public)
        assert corrected["inbounds"][0]["settings"]["clients"] == []
        assert not await _queued(db) and await db.scalar(select(state.c.requested_revision)) == 0
        assert await compare_write(db, node, 11, {"generation": 12, "image_version": final["image_version"]})
        assert await db.scalar(select(desired.c.release_install_image)) == pin
        other_version = "26.11.9" if final["image_version"] != "26.11.9" else "26.10.31"
        assert not await compare_write(db, node, 12, {"generation": 13, "image_version": other_version})
        assert await db.scalar(select(desired.c.release_install_image)) == pin
