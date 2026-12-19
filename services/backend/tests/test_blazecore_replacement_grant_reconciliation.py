"""Settle only after the current accepted runtime reports the exact grant set."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from sqlalchemy import insert, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_control.domain.archive import ARCHIVE_LAUNCHER
from app.blazecore_control.domain.release import (
    BLAZE_CAPABILITY,
    BLAZE_CORE_ID,
    BLAZE_MANAGEMENT_CAPABILITY,
    BLAZE_STABLE_IMAGE,
)
from app.blazecore_grants.application import BoundGrantProjection
from app.blazecore_grants.domain import GrantProjection
from app.blazecore_replacement.adapters import grant_reconciliation as proof
from app.blazecore_replacement.domain import PROVIDER, Artifact, Baseline, Operation
from app.blazecore_usage.adapters import BLAZE_ACCESS_CAPABILITY, blaze_credential_digest
from app.db.base import Base
from app.db.models import node_agent_blazecore_usage as usage, node_agent_registrations as registrations
from app.node_binary_transport import adapters as transport
from app.node_binary_transport.adapters import AgentBinarySession, new_message

NOW = datetime(2026, 12, 18, 19, 0, tzinfo=UTC)
NODE = str(uuid4())
EPOCH = str(uuid4())
SYNC = str(uuid4())
SUBSCRIPTION = uuid4()
EXPIRY = int(NOW.timestamp()) + 60
OLD_REPORT = NOW - timedelta(seconds=2)
ARTIFACT = Artifact(PROVIDER, "gh:42", "v0.33", "0.33", "b" * 40, 31, "blazecore-linux-amd64.tar.gz", 1024,
                    "sha256:" + "c" * 64, ARCHIVE_LAUNCHER)
BASELINE = Baseline(NODE, 7, BLAZE_STABLE_IMAGE, 2, None, None, None, None, 10, str(uuid4()), "8")
OP = Operation(str(uuid4()), 1, "reconciling", BASELINE, ARTIFACT, int(NOW.timestamp()) + 180,
               executable_digest="sha256:" + "e" * 64, result_generation=8,
               result_profile_revision=2, result_epoch=EPOCH, result_native_generation="9")
SEEN = proof.GrantObservation(8, EPOCH, "9", "2", SYNC, OLD_REPORT, ((str(SUBSCRIPTION), EXPIRY),))
PROFILE = {"ports": {}}
GRANT = {"subscription_uuid": str(SUBSCRIPTION), "credential_uuid": str(uuid4()), "expires_at": str(EXPIRY)}
DIGEST = blaze_credential_digest(GRANT)


@pytest.mark.parametrize("changed", [
    {"generation": 7}, {"epoch": str(uuid4())}, {"native_generation": "8"},
    {"received_at": NOW - timedelta(seconds=36)}, {"received_at": NOW + timedelta(seconds=1)},
])
def test_access_observation_must_be_current_and_causally_bound(changed):
    assert proof.matches_access_observation(OP, SEEN, NOW)
    assert not proof.matches_access_observation(OP, replace(SEEN, **changed), NOW)
    assert not proof.matches_access_observation(replace(OP, phase="running"), SEEN, NOW)


async def _seeded_usage(engine):
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(insert(registrations).values(
            node_uuid=NODE, display_name="Disposable grant receipt", status="approved",
            created_at=NOW, last_seen_at=NOW, agent_version="fixture", secret_hash="0" * 64, capabilities=[],
        ))
        await conn.execute(insert(usage).values(
            node_uuid=NODE, generation=8, epoch=EPOCH, subscription_uuid=SUBSCRIPTION, uplink="0", downlink="0",
            issued_at=OLD_REPORT, lease_observed_at=NOW, lease_expires_at=str(EXPIRY), issued_expiry=str(EXPIRY),
            issued_revision="2", issued_sync_id=SYNC, issued_profile_revision=2, confirmed_profile_revision=2,
            issued_credential_digest=DIGEST, confirmed_credential_digest=DIGEST,
        ))
    return async_sessionmaker(engine, expire_on_commit=False)


@pytest.mark.asyncio
async def test_exact_receipt_omitted_revoked_and_extra_subjects_fail_closed(tmp_path, monkeypatch):
    expected = [GRANT]

    async def latest(*args, **kwargs):
        return BoundGrantProjection(BASELINE.group_id, GrantProjection(expected))

    monkeypatch.setattr(proof, "build_checked_blaze_grants", latest)
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'exact-grants.db'}")
    try:
        sessions = await _seeded_usage(engine)
        async with sessions() as db:
            assert await proof.confirms_current_grants(db, OP, PROFILE, SEEN, NOW)
            empty = replace(SEEN, expiring_subjects=())
            extra = replace(SEEN, expiring_subjects=SEEN.expiring_subjects + ((str(uuid4()), EXPIRY),))
            assert not await proof.confirms_current_grants(db, OP, PROFILE, empty, NOW)
            assert not await proof.confirms_current_grants(db, OP, PROFILE, extra, NOW)
            wrong_sync = replace(SEEN, sync_id=str(uuid4()))
            assert not await proof.confirms_current_grants(db, OP, PROFILE, wrong_sync, NOW)
            await db.execute(update(usage).values(lease_observed_at=OLD_REPORT - timedelta(seconds=1)))
            assert not await proof.confirms_current_grants(db, OP, PROFILE, SEEN, NOW)
            await db.execute(update(usage).values(
                lease_observed_at=NOW, issued_credential_digest="d" * 64, confirmed_credential_digest="d" * 64,
            ))
            assert not await proof.confirms_current_grants(db, OP, PROFILE, SEEN, NOW)
            expected.clear()
            assert not await proof.confirms_current_grants(db, OP, PROFILE, SEEN, NOW)
            assert await proof.confirms_current_grants(db, OP, PROFILE, empty, NOW)
            assert not await proof.confirms_current_grants(db, OP, None, empty, NOW)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_unbound_default_requires_the_accepted_empty_live_observation():
    unbound = replace(OP, baseline=replace(BASELINE, group_id=None, profile_revision=0), result_profile_revision=0)
    assert not await proof.confirms_current_grants(None, unbound, None, SEEN, NOW)
    assert await proof.confirms_current_grants(None, unbound, None, replace(SEEN, expiring_subjects=()), NOW)


@pytest.mark.asyncio
async def test_transport_settles_only_a_new_accepted_current_report(monkeypatch):
    session = AgentBinarySession(NODE, "synthetic-only")
    session._session_capabilities = {BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY}
    session._last_sent_blaze_generation = 8
    accepted, attempted = [False], []

    async def record(generation, report):
        return accepted[0]

    async def settle(seen):
        attempted.append(seen)

    monkeypatch.setattr(session, "_record_current_blaze_access", record)
    monkeypatch.setattr(session, "_settle_blaze_replacement", settle)
    message = new_message("blazecore_access", NODE, generation=8, core_id=BLAZE_CORE_ID,
                          payload={"epoch": EPOCH, "revision": "2", "runtime_generation": "9", "subjects": []})
    await session._receive_blazecore_access(message)
    assert not attempted
    accepted[0] = True
    await session._receive_blazecore_access(message)
    await session._receive_blazecore_access(message)
    older = new_message("blazecore_access", NODE, generation=8, core_id=BLAZE_CORE_ID,
                        payload={"epoch": EPOCH, "revision": "1", "runtime_generation": "8", "subjects": []})
    await session._receive_blazecore_access(older)
    assert len(attempted) == 1 and attempted[0].generation == 8 and attempted[0].access_revision == "2"


@pytest.mark.asyncio
async def test_failed_settlement_retries_only_on_an_accepted_report_then_deduplicates(monkeypatch):
    session = AgentBinarySession(NODE, "synthetic-only")
    session._session_capabilities = {
        BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY, transport.BLAZE_REPLACE_ACTIVATION,
    }
    session._last_sent_blaze_generation = 8
    record = AsyncMock(side_effect=[True, False, True, True])
    finish = AsyncMock(side_effect=[SQLAlchemyError("temporary storage failure"), None])
    monkeypatch.setattr(session, "_record_current_blaze_access", record)
    monkeypatch.setattr(transport, "SessionLocal", MagicMock())
    monkeypatch.setattr(transport.SqlReplacement, "finish_access", finish)
    message = new_message("blazecore_access", NODE, generation=8, core_id=BLAZE_CORE_ID,
                          payload={"epoch": EPOCH, "revision": "2", "runtime_generation": "9", "subjects": []})
    for attempts in (1, 1, 2, 2):
        await session._receive_blazecore_access(message)
        assert finish.await_count == attempts
    first, retry = (call.args[1] for call in finish.await_args_list)
    assert first is not retry
    assert replace(first, received_at=retry.received_at) == retry
