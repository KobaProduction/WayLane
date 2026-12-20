"""Renew the deployed TLS slot even when its source draft has changed."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_apply.domain import ApplyConflict, RevisionKey
from app.blazecore_control.domain.release import BLAZE_STABLE_IMAGE, blaze_pilot_config
from app.blazecore_profile.adapters import document_profile_payload
from app.composable_presets.adapters import ensure_tls_pair_block
from app.core_catalog_bindings.adapters import attach
from app.core_configs_catalog.adapters import apply_plan, editor
from app.core_configs_catalog.adapters.document import modern_entries
from app.core_configs_catalog.adapters.tls_refresh import due_profiles, refresh_profile
from app.db.base import Base
from app.db.models import (
    blazecore_saved_configs as saved,
    node_agent_blazecore_desired as desired,
    node_agent_blazecore_profiles as profiles,
    node_agent_registrations as registry,
)
from app.node_binary_transport.adapters import AgentBinarySession
from app.routers import core_catalog_fields_http as native, tls_presets as routes
from tests.core_editor_fixtures import modern_draft
from tests.test_node_blazecore_swap import MODERN
from tests.test_saved_blazecore_tls_pair_bindings import make_tls_pair, tls_listener


async def _receipt(db, node, operation, mode="swap", disruptive=False):
    await apply_plan.receive(db, node, 3, {
        "operation_id": operation, "mode": mode, "epoch": str(uuid4()), "native_generation": "7",
        "disruptive": disruptive, "sections": ["certificates"], "objects": [],
    })


async def _deploy(db, node, config):
    now = datetime.now(UTC)
    await db.execute(insert(registry).values(
        node_uuid=node, secret_hash="a" * 64, display_name="tls", agent_version="test",
        status="approved", capabilities=MODERN, created_at=now,
    ))
    await db.execute(insert(desired).values(
        node_uuid=node, generation=3, applied_generation=3, action="deploy", image=BLAZE_STABLE_IMAGE,
        config=blaze_pilot_config(BLAZE_STABLE_IMAGE), runtime_status="running", updated_at=now,
    ))
    await db.commit()
    key = RevisionKey(node, config, 3, 0, 3)
    operation = (await apply_plan.prepare(db, key))["operation_id"]
    await _receipt(db, node, operation)
    await editor.confirm_saved_assignment(db, key, operation, confirm_disruption=False)
    await apply_plan.finish(db, node, 3, 1, "applied")
    await db.execute(update(profiles).values(status="applied", applied_revision=1))
    await db.commit()


async def _document(db):
    cert, key = make_tls_pair("private.example")
    preset = await routes.create_tls_preset(routes.CertificateInput(name="pair", certificate=cert, private_key=key), db=db)
    block = await ensure_tls_pair_block(db, preset["id"])
    config = (await modern_draft(db, "TLS Core"))["id"]
    await native.append_saved_native_entries(db, config, 1, [tls_listener()])
    await attach(db, config, 2, block["id"], 1, pin=True, insertion_mode="merge",
                 target_pointer="/inbounds/private-tls-listener/protocol/tls_targets/1")
    return config, preset["id"]


@pytest.mark.asyncio
@pytest.mark.parametrize(("mode", "disruptive"), [("patch", False), ("swap", True), ("swap", False)])
async def test_certificate_rotation_checks_then_queues_only_the_deployed_pair(tmp_path, monkeypatch, mode, disruptive):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'renew.db'}")
    node = str(uuid4())
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            config, preset = await _document(db)
            await _deploy(db, node, config)
            await db.execute(update(saved).values(revision=4, encrypted_native_config="unpublished-draft"))
            await db.commit()
            cert, key = make_tls_pair("private.example")
            body = routes.ManualCertificateRotation(certificate=cert, private_key=key)
            result = await routes.rotate_certificate(preset, body, db=db)
            assert result["agent_count"] == 1
            now = datetime.now(UTC)
            assert await due_profiles(db, now) == [(node, 3)]
            await db.commit()
            await refresh_profile(db, now, node, 3)
            plan = await apply_plan.pending(db, node, 3)
            assert plan["status"] == "checking" and key not in str(plan)
            assert await db.scalar(select(profiles.c.revision)) == 1
            await _receipt(db, node, plan["operation_id"], mode, disruptive)
            if mode == "swap":
                with pytest.raises(ApplyConflict, match="interruption" if disruptive else "live certificate"):
                    await refresh_profile(db, now + timedelta(seconds=6), node, 3)
                assert (await apply_plan.pending(db, node, 3))["status"] == "ready"
                assert await db.scalar(select(profiles.c.revision)) == 1
                return
            await refresh_profile(db, now + timedelta(seconds=6), node, 3)
            await db.commit()
            assert (await apply_plan.pending(db, node, 3))["status"] == "queued"
            row = (await db.execute(select(profiles))).mappings().one()
            assert row["revision"] == 2 and row["source_config_revision"] == 3 and row["tls_refresh_at"] is None
            expected = tls_listener()
            expected["protocol"]["tls_targets"]["zeta.private.example"].update(cert=cert, key=key)
            assert modern_entries(row["encrypted_native_config"]) == [expected]
            assert key not in str(row)
            wire = await document_profile_payload(db, dict(row))
            AgentBinarySession._bind_confirmed_blaze_candidate(await apply_plan.pending(db, node, 3), wire)
            assert wire["operation_id"] == plan["operation_id"]
            assert wire["revision"] == 2 and wire["expected_mode"] == "patch"
    finally:
        await engine.dispose()
