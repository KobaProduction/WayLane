"""Offline phase/locking acceptance. Never dispatch to a real Node or resolve GitHub."""

from asyncio import gather
from dataclasses import asdict, replace
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_control.domain.archive import ARCHIVE_LAUNCHER, encode_archive_config
from app.blazecore_control.domain.release import (
    BLAZE_CAPABILITY,
    BLAZE_MANAGEMENT_CAPABILITY,
    BLAZE_STABLE_IMAGE,
    blaze_pilot_config,
)
from app.blazecore_grants.domain import BLAZE_ACCESS_CAPABILITY
from app.blazecore_profile.domain import BLAZE_PROFILE_CAPABILITY
from app.blazecore_replacement.adapters import SqlReplacement
from app.blazecore_replacement.adapters.wire import payload, received
from app.blazecore_replacement.application import Replacement
from app.blazecore_replacement.domain import (
    ACTIVATION,
    ARCHIVE_CAPABILITY,
    CAPABILITY,
    PROVIDER,
    Artifact,
    Baseline,
    Conflict,
    Report,
    baseline_payload,
    current_phase,
    delivery_state,
)
from app.db.base import Base
from app.db.models import (
    node_agent_blazecore_desired as desired,
    node_agent_registrations as registrations,
)
from app.models.admin import AdminDetails, AdminRoleData
from app.routers.node_blazecore_replacement_http import _activation_ready

ARTIFACT = Artifact(PROVIDER, "gh:42", "v0.33", "0.33", "b" * 40, 31, "blazecore-linux-amd64.tar.gz", 1024,
                    "sha256:" + "c" * 64, ARCHIVE_LAUNCHER)
BASELINE = Baseline(str(uuid4()), 7, BLAZE_STABLE_IMAGE, 2, None, None, None, None, 10, str(uuid4()), "8")
EXECUTABLE = "sha256:" + "e" * 64


class MemoryStore:
    def __init__(self) -> None:
        self.baseline = BASELINE
        self.op = None
        self.adopted = None
        self.activation = True

    async def lock_baseline(self, node, *, activation=False):
        if activation and not self.activation:
            raise Conflict("activation_unavailable")
        assert node == self.baseline.node_uuid
        return self.baseline

    async def preview_baseline(self, node):
        return await self.lock_baseline(node, activation=True)

    async def current(self, node, *, lock=False):
        return self.op

    async def save(self, op):
        self.op = op

    async def commit(self):
        pass

    async def adopt(self, op, report):
        self.adopted = (op, report)


def prepared_receipt(op):
    return Report(op.operation_id, "prepared", "f" * 64, ARTIFACT.version, ARTIFACT.archive_digest,
                  ARTIFACT.launcher_image, EXECUTABLE)


async def prepare(store):
    return await Replacement(store, 1000).prepare(BASELINE.node_uuid, 9, 7, 2, ARTIFACT)


async def ready_and_confirmed(store):
    op = await prepare(store)
    working = Replacement(store, 1010)
    prepared = await working.report(BASELINE.node_uuid, 7, "prepare", prepared_receipt(op))
    confirming = await working.confirm(BASELINE.node_uuid, op.operation_id, 9, prepared.fingerprint)
    return confirming


@pytest.mark.asyncio
async def test_prepare_does_not_change_serving_epoch_or_reserve_active_generation():
    store = MemoryStore()
    op = await prepare(store)
    assert op.phase == "preparing" and store.baseline == BASELINE and store.adopted is None
    with pytest.raises(Conflict, match="replacement_not_prepared"):
        await Replacement(store, 1001).confirm(BASELINE.node_uuid, op.operation_id, 9, op.fingerprint)
    with pytest.raises(Conflict, match="invalid_prepare_receipt"):
        invalid = replace(prepared_receipt(op), archive_digest="sha256:" + "0" * 64)
        await Replacement(store, 1002).report(BASELINE.node_uuid, 7, "prepare", invalid)
    applied = await Replacement(store, 1003).report(BASELINE.node_uuid, 7, "prepare", prepared_receipt(op))
    assert applied.phase == "prepared" and applied.fingerprint != op.fingerprint
    with pytest.raises(Conflict, match="replacement_changed"):
        await Replacement(store, 1004).confirm(BASELINE.node_uuid, op.operation_id, 9, op.fingerprint)
    store.activation = False
    with pytest.raises(Conflict, match="activation_unavailable"):
        await Replacement(store, 1005).confirm(BASELINE.node_uuid, op.operation_id, 9, applied.fingerprint)


@pytest.mark.parametrize("changed", [
    {"generation": 8}, {"profile_revision": 3}, {"group_id": 11},
    {"tls_revision": 2}, {"epoch": str(uuid4())}, {"source_revision": 5},
])
@pytest.mark.asyncio
async def test_confirmation_rechecks_exact_baseline(changed):
    store = MemoryStore()
    op = await prepare(store)
    service = Replacement(store, 1001)
    prepared = await service.report(BASELINE.node_uuid, 7, "prepare", prepared_receipt(op))
    store.baseline = replace(BASELINE, **changed)
    with pytest.raises(Conflict, match="baseline_changed"):
        await service.confirm(BASELINE.node_uuid, op.operation_id, 9, prepared.fingerprint)
    assert store.op == prepared and store.adopted is None


@pytest.mark.asyncio
async def test_measured_runtime_is_not_an_access_receipt_or_application_success():
    store = MemoryStore()
    op = await ready_and_confirmed(store)
    assert op.expires_at == 1600
    assert (await Replacement(store, 1011).dispatch(BASELINE.node_uuid, may_activate=False)) is None
    dispatched, action = await Replacement(store, 1011).dispatch(BASELINE.node_uuid, may_activate=True)
    command = payload(dispatched, action)
    assert action == "confirm" and command["target_generation"] == 8
    assert command["commit_deadline"] == 1190 < command["expires_at"] == 1600
    assert "commit_deadline" not in payload(dispatched, "prepare")
    receipt = replace(prepared_receipt(op), status="running", applied_generation=8,
                      runtime_epoch=str(uuid4()), native_generation="1", profile_revision=2)
    assert dispatched.confirm_delivery == "possible"
    replay, replay_action = await Replacement(store, 1013).dispatch(BASELINE.node_uuid, may_activate=True)
    assert replay == dispatched and replay_action == action
    assert await Replacement(store, 1400).dispatch(BASELINE.node_uuid, may_activate=True) is None
    with pytest.raises(Conflict, match="invalid_switch_receipt"):
        await Replacement(store, 1401).report(BASELINE.node_uuid, 7, "confirm", receipt)
    result = await Replacement(store, 1401).report(
        BASELINE.node_uuid, 7, "confirm", receipt, confirm_sent_on_session=True)
    assert result.phase == "reconciling" and store.adopted == (dispatched, receipt)
    with pytest.raises(Conflict, match="invalid_switch_receipt"):
        await Replacement(store, 1402).report(BASELINE.node_uuid, 7, "confirm", receipt, confirm_sent_on_session=True)


@pytest.mark.asyncio
async def test_uncertain_switch_never_claims_old_access_recovered():
    store = MemoryStore()
    await ready_and_confirmed(store)
    op, _ = await Replacement(store, 1011).dispatch(BASELINE.node_uuid, may_activate=True)
    assert current_phase(op, 1400) == "rollback_unknown"
    reported = replace(prepared_receipt(op), status="rolled_back", applied_generation=7,
                       runtime_epoch=str(uuid4()), native_generation="1", profile_revision=2)
    result = await Replacement(store, 1400).report(
        BASELINE.node_uuid, 7, "confirm", reported, confirm_sent_on_session=True)
    assert result.phase == "rollback_unknown" and store.adopted is None


@pytest.mark.asyncio
async def test_expired_confirm_unlocks_only_when_authoritatively_never_dispatched():
    store = MemoryStore()
    old = await ready_and_confirmed(store)
    assert old.confirm_delivery == "never" and current_phase(old, 1190) == "expired"
    assert await Replacement(store, 1190).dispatch(BASELINE.node_uuid, may_activate=True) is None
    new = await Replacement(store, 1191).prepare(BASELINE.node_uuid, 9, 7, 2, ARTIFACT)
    assert new.operation_id != old.operation_id and store.baseline == BASELINE

    store.op = replace(old, confirm_delivery=delivery_state("confirming", {}))
    assert await Replacement(store, 1100).dispatch(BASELINE.node_uuid, may_activate=True) is None
    assert current_phase(store.op, 1191) == "rollback_unknown"
    with pytest.raises(Conflict, match="replacement_in_progress"):
        await Replacement(store, 1192).prepare(BASELINE.node_uuid, 9, 7, 2, ARTIFACT)


@pytest.mark.asyncio
async def test_activation_view_only_for_same_current_writer_with_matching_readonly_baseline():
    store = MemoryStore()
    now = int(datetime.now(UTC).timestamp())
    service = Replacement(store, now)
    op = await service.prepare(BASELINE.node_uuid, 9, 7, 2, ARTIFACT)
    owner = AdminDetails(id=9, username="fixture", role=AdminRoleData(is_owner=True))
    other_owner = owner.model_copy(update={"id": 10})
    delegated = owner.model_copy(update={"role": None})
    assert not await _activation_ready(store, op, owner)
    ready = await service.report(BASELINE.node_uuid, 7, "prepare", prepared_receipt(op))
    assert await _activation_ready(store, ready, owner)
    assert not await _activation_ready(store, ready, other_owner)
    assert not await _activation_ready(store, ready, delegated)
    store.baseline = replace(BASELINE, group_id=11)
    assert not await _activation_ready(store, ready, owner)
    assert store.op == ready and store.adopted is None


def test_prepared_wire_has_exact_version_and_contract():
    proof = {"operation_id": str(uuid4()), "prepared_fingerprint": "f" * 64, "version": ARTIFACT.version,
             "archive_digest": ARTIFACT.archive_digest, "launcher_image": ARTIFACT.launcher_image,
             "executable_digest": EXECUTABLE}
    action, report = received("prepare", "prepared", proof)
    assert action == "prepare" and report.version == ARTIFACT.version
    _, expiry = received("confirm", "failed", proof, error_code="replacement_commit_expired")
    assert expiry.failure_code == "replacement_commit_expired"
    _, private = received("confirm", "failed", proof, error_code="unknown external error")
    assert private.failure_code is None
    with pytest.raises(Conflict):
        received("prepare", "running", proof)


def test_only_one_complete_active_artifact_identity_is_accepted():
    original = baseline_payload(BASELINE)
    assert original["prior_image"] == BLAZE_STABLE_IMAGE
    assert "prior_archive_digest" not in original and Baseline(**original) == BASELINE
    archive = replace(BASELINE, prior_image=None, prior_archive_digest=ARTIFACT.archive_digest,
        prior_archive_version=ARTIFACT.version, prior_launcher_image=ARTIFACT.launcher_image,
        prior_executable_digest=EXECUTABLE)
    assert Baseline(**baseline_payload(archive)) == archive
    with pytest.raises(Conflict, match="invalid_prior_artifact"):
        replace(archive, prior_image=BLAZE_STABLE_IMAGE)
    with pytest.raises(Conflict, match="invalid_prior_artifact"):
        replace(archive, prior_executable_digest=None)
    with pytest.raises(Conflict, match="invalid_prior_artifact"):
        replace(archive, prior_launcher_image=BLAZE_STABLE_IMAGE)


async def _seeded_db(engine):
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    now = datetime.now(UTC)
    node = str(uuid4())
    async with sessions() as db:
        await db.execute(insert(registrations).values(node_uuid=node, display_name="Disposable replacement", status="approved",
            created_at=now, last_seen_at=now, agent_version="fixture", secret_hash="0" * 64,
            capabilities=[BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, ARCHIVE_CAPABILITY, CAPABILITY, ACTIVATION,
                          BLAZE_ACCESS_CAPABILITY, BLAZE_PROFILE_CAPABILITY]))
        await db.execute(insert(desired).values(node_uuid=node, generation=7, applied_generation=7,
            action="deploy", image=BLAZE_STABLE_IMAGE, config=blaze_pilot_config(BLAZE_STABLE_IMAGE),
            runtime_status="running", reported_at=now, updated_at=now))
        await db.commit()
    return sessions, node


async def _competing_prepares(engine):
    sessions, node = await _seeded_db(engine)

    async def try_prepare(actor):
        async with sessions() as db:
            try:
                return await Replacement(SqlReplacement(db), 100).prepare(node, actor, 7, 0, ARTIFACT)
            except Conflict as exc:
                return str(exc)

    first, second = await gather(try_prepare(1), try_prepare(2))
    assert "replacement_in_progress" in (first, second)
    winner = first if not isinstance(first, str) else second
    assert winner.phase == "preparing"
    async with sessions() as db:
        row = (await db.execute(select(desired).where(desired.c.node_uuid == node))).mappings().one()
        assert (row["generation"], row["applied_generation"], row["image"]) == (7, 7, BLAZE_STABLE_IMAGE)
        op = await SqlReplacement(db).current(node)
        assert op == winner
        await db.execute(update(registrations).where(registrations.c.node_uuid == node).values(capabilities=[]))
        await db.commit()
    async with sessions() as db:
        assert (await SqlReplacement(db).current(node)).phase == "preparing"
        with pytest.raises(Conflict, match="node_not_ready"):
            await Replacement(SqlReplacement(db), 101).dispatch(node, may_activate=True)


@pytest.mark.asyncio
async def test_saved_archive_is_exact_recurrent_baseline_and_launch_is_not_queued(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'recurrent.db'}")
    try:
        sessions, node = await _seeded_db(engine)
        async with sessions() as db:
            prior = encode_archive_config(asdict(ARTIFACT), EXECUTABLE)
            await db.execute(update(desired).where(desired.c.node_uuid == node).values(image=None, config=prior))
            await db.commit()
        async with sessions() as db:
            next_artifact = replace(ARTIFACT, version="0.34", tag="v0.34", release_id="gh:43",
                                    archive_digest="sha256:" + "7" * 64)
            op = await Replacement(SqlReplacement(db), 100).prepare(node, 1, 7, 0, next_artifact)
            actual = payload(op, "prepare")["baseline"]
            assert actual["prior_image"] is None and actual["prior_archive_version"] == "0.33"
            assert actual["prior_executable_digest"] == EXECUTABLE and actual["prior_launcher_image"] == ARCHIVE_LAUNCHER
            assert op.phase == "preparing" and op.target_generation == 8
        async with sessions() as db:
            row = (await db.execute(select(desired).where(desired.c.node_uuid == node))).mappings().one()
            assert row["generation"] == row["applied_generation"] == 7 and row["config"] == prior
            await db.execute(update(desired).where(desired.c.node_uuid == node).values(image=BLAZE_STABLE_IMAGE))
            await db.commit()
        async with sessions() as db:
            with pytest.raises(Conflict, match="running_baseline_required"):
                await SqlReplacement(db).lock_baseline(node)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_sqlite_single_prepare_does_not_change_serving_generation(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'replacement.db'}")
    try:
        await _competing_prepares(engine)
    finally:
        await engine.dispose()


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgresql_single_prepare_does_not_change_serving_generation(postgres_engine):
    await _competing_prepares(postgres_engine)
