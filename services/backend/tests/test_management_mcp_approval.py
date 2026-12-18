"""An approval can change exactly one saved version, and never its Nodes."""

import asyncio
from uuid import UUID

import pytest
import pytest_asyncio
from cryptography.fernet import Fernet
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_configs_catalog.adapters import repository
from app.db.base import Base
from app.db.models import blazecore_apply_plans, core_editor_history, node_agent_blazecore_desired
from app.management_mcp.adapters.approvals import SqlReviewedEditor, SqlReviews, persist_grace_proposal
from app.management_mcp.adapters.changes import SqlChangePreview
from app.management_mcp.application.approvals import make_decision
from app.management_mcp.application.changes import stage_reload_grace
from app.management_mcp.domain.access import ToolRejected
from app.management_mcp.domain.approvals import ReviewConflict
from app.management_mcp.domain.changes import GraceChange
from tests.test_management_mcp_staging import CLOCK, principal, saved_document


@pytest_asyncio.fixture
async def sessions(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    db_engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'mcp-approvals.db'}")
    try:
        async with db_engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        yield async_sessionmaker(db_engine, expire_on_commit=False)
    finally:
        await db_engine.dispose()


async def _stage(db, config, seconds):
    actor = principal(config)
    result = await stage_reload_grace(SqlChangePreview(db), actor, GraceChange(config, 2, seconds), CLOCK)
    return await persist_grace_proposal(db, actor, result, lambda: CLOCK)


async def _decide(db, proposal, *, decision="approve", now=CLOCK, fingerprint=None):
    return await make_decision(
        SqlReviews(db), SqlReviewedEditor(db), UUID(proposal["proposal_id"]),
        fingerprint or proposal["review_fingerprint"], decision, "test-operator", lambda: now,
    )


async def _committed_decision(sessions, proposal):
    async with sessions() as db:
        try:
            result = await _decide(db, proposal)
            await db.commit()
            return result
        except ReviewConflict:
            await db.rollback()
            return None


async def _assert_one_approved_revision(db, config):
    assert (await repository.saved_row(db, str(config)))["revision"] == 3
    archived = (await db.execute(select(core_editor_history.c.revision).where(
        core_editor_history.c.blaze_id == str(config),
    ))).scalars().all()
    assert sorted(archived) == [1, 2]
    assert (await db.execute(select(blazecore_apply_plans))).all() == []
    assert (await db.execute(select(node_agent_blazecore_desired))).all() == []


async def _exercise_concurrent(sessions):
    async with sessions() as db:
        config = await saved_document(db)
        proposal = await _stage(db, config, 45)
        assert proposal["state"] == "pending" and proposal["persisted"] and not proposal["applied"]
    results = await asyncio.gather(*[_committed_decision(sessions, proposal) for _ in range(2)])
    assert sum(result is not None and result.state == "applied" for result in results) == 1
    async with sessions() as db:
        await _assert_one_approved_revision(db, config)
        receipt = await SqlReviews(db).get(UUID(proposal["proposal_id"]))
        assert receipt.revision == 3 and receipt.view(CLOCK)["runtime_changed"] is False
        assert (await SqlChangePreview(db).grace(GraceChange(config, 3, 45)))[0].seconds == 45


@pytest.mark.asyncio
async def test_two_sqlite_requests_make_only_one_saved_edit(sessions):
    await _exercise_concurrent(sessions)


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_two_postgres_requests_make_only_one_saved_edit(postgres_engine, postgres_sessions, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await _exercise_concurrent(postgres_sessions)


@pytest.mark.asyncio
async def test_wrong_fingerprint_expiry_decline_and_stale_are_terminal(sessions):
    async with sessions() as db:
        config = await saved_document(db)
        proposals = [await _stage(db, config, seconds) for seconds in (11, 12, 13, 14)]
        with pytest.raises(ReviewConflict):
            await _decide(db, proposals[0], fingerprint=proposals[1]["review_fingerprint"])
        await db.rollback()
        result = await _decide(db, proposals[1], now=CLOCK + 120)
        assert result.state == "expired"
        await db.commit()
        assert (await _decide(db, proposals[2], decision="decline")).state == "declined"
        await db.commit()
        assert (await _decide(db, proposals[0])).state == "applied"
        await db.commit()
        assert (await _decide(db, proposals[3])).state == "stale"
        await db.commit()
        await _assert_one_approved_revision(db, config)


@pytest.mark.asyncio
async def test_decision_rolls_back_document_and_receipt_as_one_unit(sessions):
    async with sessions() as db:
        config = await saved_document(db)
        proposal = await _stage(db, config, 42)
        assert (await _decide(db, proposal)).state == "applied"
        await db.rollback()
        assert (await repository.saved_row(db, str(config)))["revision"] == 2
        receipt = await SqlReviews(db).get(UUID(proposal["proposal_id"]))
        assert receipt.state == "pending" and receipt.revision is None

async def _committed_stage(sessions, config, seconds):
    async with sessions() as db:
        return await _stage(db, config, seconds)


@pytest.mark.asyncio
async def test_stage_deduplicates_concurrent_retries_and_bounds_active_requests(sessions):
    async with sessions() as db:
        config = await saved_document(db)
    proposals = await asyncio.gather(*[_committed_stage(sessions, config, 42) for _ in range(2)])
    assert proposals[0]["proposal_id"] == proposals[1]["proposal_id"]
    assert proposals[0]["review_fingerprint"] == proposals[1]["review_fingerprint"]
    async with sessions() as db:
        assert len(await SqlReviews(db).list(CLOCK)) == 1
        # Model a full bounded active queue without 64 duplicate editor compiles.
        from sqlalchemy import insert

        from app.db.models import management_mcp_proposals as table

        seed = (await db.execute(select(table))).mappings().one()
        await db.execute(insert(table), [{**dict(seed), "proposal_id": str(UUID(int=index + 1))}
                                         for index in range(63)])
        await db.commit()
        with pytest.raises(ToolRejected, match="not_available"):
            await _stage(db, config, 43)

@pytest.mark.asyncio
async def test_owner_capacity_separates_active_from_retained_history(sessions):
    async with sessions() as db:
        config = await saved_document(db)
        first = await _stage(db, config, 17)
        second = await _stage(db, config, 29)
        await _decide(db, first, decision="decline")
        await db.commit()
        store = SqlReviews(db)
        listed = await store.list(CLOCK)
        [current] = await store.owner_capacities(listed, CLOCK)
        assert current.config_id == config and current.active == 1 and current.retained == 2

        at_expiry = second["expires_at_unix"]
        [expired] = await store.owner_capacities(await store.list(at_expiry), at_expiry)
        assert expired.active == 0 and expired.retained == 2
        assert (await store.get(UUID(first["proposal_id"]))).state == "declined"
        pending = await store.get(UUID(second["proposal_id"]))
        assert pending.state == "pending" and pending.view(at_expiry)["state"] == "expired"
        assert not await store.owner_capacities([], at_expiry)
