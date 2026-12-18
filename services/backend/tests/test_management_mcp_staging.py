"""Synthetic MCP proposal checks on the real protected editor and node catalog."""

import json
import logging
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_control.domain.release import (
    BLAZE_CAPABILITY,
    BLAZE_MANAGEMENT_CAPABILITY,
    BLAZE_STABLE_IMAGE,
    blaze_pilot_config,
)
from app.blazecore_grants.domain import BLAZE_ACCESS_CAPABILITY
from app.blazecore_native_gate.adapters.document import BLAZE_DOCUMENT_CAPABILITY, BLAZE_NATIVE_CAPABILITY
from app.blazecore_profile.domain import BLAZE_PROFILE_CAPABILITY, BLAZE_SWAP_CAPABILITY
from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.adapters.document import encode_source
from app.core_editor_draft.domain import DraftConflict
from app.db.base import Base
from app.db.models import (
    blazecore_apply_plans,
    node_agent_blazecore_desired,
    node_agent_blazecore_profiles,
    node_agent_registrations,
)
from app.management_mcp.adapters.change_tools import AssignmentArguments, GraceArguments, change_tools
from app.management_mcp.adapters.changes import SqlChangePreview
from app.management_mcp.application.changes import stage_assignment, stage_reload_grace
from app.management_mcp.domain.access import AccessDenied, Principal
from app.management_mcp.domain.changes import AssignmentChange, GraceChange, StageConflict
from tests.core_editor_fixtures import append_modern_entries, modern_draft
from tests.test_saved_blazecore_protected_json import listener

CLOCK = 200
SECRET = "synthetic-only-listener-password"
CAPABILITIES = [
    BLAZE_ACCESS_CAPABILITY, BLAZE_CAPABILITY, BLAZE_DOCUMENT_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY,
    BLAZE_NATIVE_CAPABILITY, BLAZE_PROFILE_CAPABILITY, BLAZE_SWAP_CAPABILITY,
]


@pytest_asyncio.fixture
async def fixture_db(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    db_engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'mcp-stage.db'}")
    try:
        async with db_engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(db_engine, expire_on_commit=False)() as db:
            yield db
    finally:
        await db_engine.dispose()


def principal(config, node=None, *, subject="synthetic-actor"):
    scopes = {f"waylane:stage:core:blazecore:{config}"}
    if node is not None:
        scopes.add(f"waylane:stage:node:{node}")
    return Principal("https://issuer.invalid", subject, "fixture-client", frozenset(scopes))


async def saved_document(db):
    document = await modern_draft(db, "Synthetic saved Core")
    entry = listener()
    entry["protocol"]["password"] = SECRET
    await append_modern_entries(db, document["id"], document["revision"], [entry])
    return UUID(document["id"])


@pytest.mark.asyncio
async def test_real_editor_grace_proposal_redacts_original_and_does_not_save(fixture_db, caplog):
    config = await saved_document(fixture_db)
    before = await repository.saved_row(fixture_db, str(config))
    reader = SqlChangePreview(fixture_db)
    change = GraceChange(config, 2, 60)
    with caplog.at_level(logging.INFO, logger="waylane.management_mcp.stage"):
        result = await stage_reload_grace(reader, principal(config), change, CLOCK)
        second = await stage_reload_grace(reader, principal(config, subject="other"), change, CLOCK)
    assert result["current"] == {"mode": "default", "seconds": 300}
    assert result["proposed"] == {"mode": "explicit", "seconds": 60}
    assert not result["persisted"] and not result["applied"] and not result["approval_granted"]
    assert result["expires_at_unix"] == CLOCK + 120
    assert result["review_fingerprint"] != second["review_fingerprint"]
    assert SECRET not in json.dumps(result) and SECRET not in caplog.text
    assert "approval=none outcome=proposal" in caplog.text
    assert await repository.saved_row(fixture_db, str(config)) == before
    with pytest.raises(DraftConflict):
        await stage_reload_grace(reader, principal(config), GraceChange(config, 1, None), CLOCK)


@pytest.mark.asyncio
async def test_exact_grants_required_before_touching_any_target():
    node, config = uuid4(), uuid4()
    with pytest.raises(AccessDenied):
        await stage_reload_grace(None, principal(uuid4()), GraceChange(config, 1, 0), CLOCK)
    with pytest.raises(AccessDenied):
        await stage_assignment(None, principal(config, uuid4()), AssignmentChange(config, node, 1, 1, 0), CLOCK)
    with pytest.raises(AccessDenied):
        await stage_assignment(None, principal(uuid4(), node), AssignmentChange(config, node, 1, 1, 0), CLOCK)


def test_no_arbitrary_document_or_approval_payload():
    config, node = uuid4(), uuid4()
    with pytest.raises(ValidationError):
        GraceArguments(config_id=config, expected_revision=1, seconds=100, password=SECRET)
    with pytest.raises(ValidationError):
        GraceArguments(config_id=config, expected_revision=1, seconds=True)
    with pytest.raises(ValidationError):
        AssignmentArguments(config_id=config, node_uuid=node, expected_revision=1,
                            expected_generation=1, expected_profile_revision=0, confirm_disruption=True)
    assert {tool.name for tool in change_tools()} == {"stage_blazecore_reload_grace", "stage_blazecore_assignment"}


async def node_with_existing_plan(db, node: UUID, config: UUID):
    now = datetime.now(UTC)
    await db.execute(insert(node_agent_registrations).values(
        node_uuid=str(node), secret_hash="0" * 64, display_name="Secret-looking fixture text", agent_version="0.0.0",
        status="approved", capabilities=CAPABILITIES, created_at=now, last_seen_at=now,
    ))
    await db.execute(insert(node_agent_blazecore_desired).values(
        node_uuid=str(node), generation=5, applied_generation=5, action="deploy", image=BLAZE_STABLE_IMAGE,
        config=blaze_pilot_config(BLAZE_STABLE_IMAGE), updated_at=now, runtime_status="running",
    ))
    await db.execute(insert(blazecore_apply_plans).values(
        node_uuid=str(node), operation_id=str(uuid4()), config_id=str(config), config_revision=2, generation=5,
        profile_revision=0, expires=CLOCK + 120, status="ready", candidate="opaque fixture",
    ))
    await db.commit()


@pytest.mark.asyncio
async def test_offline_assignment_preserves_operator_plan_and_flags_stale_generation(fixture_db):
    config = await saved_document(fixture_db)
    node = uuid4()
    await node_with_existing_plan(fixture_db, node, config)
    plan = (await fixture_db.execute(select(blazecore_apply_plans))).mappings().one()
    reader, actor = SqlChangePreview(fixture_db), principal(config, node)
    change = AssignmentChange(config, node, 2, 5, 0)
    result = await stage_assignment(reader, actor, change, CLOCK)
    assert result["preflight"] == "offline_candidate_only" and result["node_preflight_required"]
    assert result["current_config"] == "unassigned" and result["current_config_revision"] is None
    assert result["expected_generation"] == 5 and not result["approval_granted"]
    assert (await fixture_db.execute(select(blazecore_apply_plans))).mappings().one() == plan
    desired = (await fixture_db.execute(select(node_agent_blazecore_desired))).mappings().one()
    assert desired["generation"] == 5 and desired["action"] == "deploy" and desired["runtime_status"] == "running"
    assert (await fixture_db.execute(select(node_agent_blazecore_profiles))).mappings().all() == []
    await fixture_db.execute(update(node_agent_blazecore_desired).values(generation=6, applied_generation=6))
    with pytest.raises(StageConflict, match="generation"):
        await stage_assignment(reader, actor, change, CLOCK)


@pytest.mark.asyncio
async def test_assignment_diff_does_not_expose_a_different_core(fixture_db):
    config, node = await saved_document(fixture_db), uuid4()
    other = await modern_draft(fixture_db, "Other saved Core")
    await node_with_existing_plan(fixture_db, node, config)
    await fixture_db.execute(insert(node_agent_blazecore_profiles).values(
        node_uuid=str(node), generation=5, revision=1, applied_revision=1, ports={}, status="applied",
        source_config_id=other["id"], source_config_revision=1, encrypted_native_config=encode_source([]),
        updated_at=datetime.now(UTC),
    ))
    await fixture_db.commit()
    result = await stage_assignment(SqlChangePreview(fixture_db), principal(config, node),
                                    AssignmentChange(config, node, 2, 5, 1), CLOCK)
    assert result["current_config"] == "another_config"
    assert result["current_config_revision"] is None and other["id"] not in json.dumps(result)
