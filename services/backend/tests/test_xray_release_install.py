"""Staged Xray installation fences a serving revision and adopts only exact measured receipt."""

from dataclasses import replace
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base
from app.db.models import node_agent_registrations as registrations, node_agent_xray_desired as desired
from app.db.tls import agent_tls_bindings, tls_presets
from app.xray_control.domain import StateConflict
from app.xray_release_install.adapters import SqlInstall
from app.xray_release_install.adapters.wire import payload
from app.xray_release_install.application import Install
from app.xray_release_install.domain import CAPABILITY, OBSERVE_CAPABILITY, Artifact, Conflict, Report
from app.xray_resources.adapters import sql_agent_exchange

ARTIFACT = Artifact("ghcr.io/xtls/xray-core@sha256:" + "a" * 64, "26.11.9", "b" * 40)
CONFIG = {"inbounds": [], "outbounds": [{"tag": "unchanged"}]}
PRIOR_IMAGE = "ghcr.io/xtls/xray-core@sha256:" + "d" * 64


async def _seed(engine):
    node, now = str(uuid4()), datetime.now(UTC)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(insert(registrations).values(
            node_uuid=node, display_name="Disposable Xray release", status="approved",
            secret_hash="0" * 64, agent_version="fixture", capabilities=["xray.protobuf.binary", CAPABILITY, OBSERVE_CAPABILITY],
            created_at=now, last_seen_at=now,
        ))
        await conn.execute(insert(desired).values(
            node_uuid=node, generation=4, applied_generation=4, image_version="26.10.21", config=CONFIG,
            action="deploy", runtime_status="running", region="fixture", updated_at=now, reported_at=now,
        ))
    return node


async def _read(db, node):
    return (await db.execute(select(desired).where(desired.c.node_uuid == node))).mappings().one()


async def _exact_install(engine, *, observe_after_deadline=False):
    node = await _seed(engine)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with sessions() as db:
        store = SqlInstall(db)
        use = Install(store, 100)
        op = await use.prepare(node, 17, 4, "gh:6", ARTIFACT)
        assert (await _read(db, node))["release_install_operation_id"] is None
        stage, action = await use.dispatch(op)
        assert action == "prepare" and "commit_deadline" not in payload(stage, action)
        receipt = Report(op.operation_id, "prepared", "c" * 64, ARTIFACT.image, ARTIFACT.version, None,
                         prior_image=PRIOR_IMAGE)
        with pytest.raises(Conflict, match="invalid_prepare_receipt"):
            await use.report(node, 4, "prepare", replace(receipt, prior_image="ghcr.io/xtls/xray-core:26.10.21"))
        chosen = await use.report(node, 4, "prepare", receipt)
        with pytest.raises(Conflict, match="replacement_not_prepared"):
            await use.confirm(node, op.operation_id, 18, chosen.fingerprint)
        confirmed = await use.confirm(node, op.operation_id, 17, chosen.fingerprint)
        row = await _read(db, node)
        assert row["generation"] == row["applied_generation"] == 4 and row["image_version"] == "26.10.21"
        assert row["release_install_operation_id"] == op.operation_id and row["config"] == CONFIG
        with pytest.raises(StateConflict, match="negotiated binary control"):
            await sql_agent_exchange(db).desired(node)
        issued, action = await use.dispatch(confirmed)
        assert action == "confirm" and payload(issued, action)["commit_deadline"] <= payload(issued, action)["expires_at"]
        assert await use.dispatch(issued) is None
        result = replace(receipt, status="running", applied_generation=5, prior_image=None)
        if observe_after_deadline:
            assert "commit_deadline" not in payload(issued, "observe")
            with pytest.raises(Conflict, match="invalid_switch_receipt"):
                await use.report(node, 4, "observe", result)
            completed = await Install(store, issued.commit_deadline).report(node, 4, "observe", result)
        else:
            completed = await use.report(node, 4, "confirm", result)
        assert completed.phase == "running" and completed.result_version == ARTIFACT.version
        adopted = await _read(db, node)
        assert adopted["generation"] == adopted["applied_generation"] == 5
        assert adopted["release_install_image"] == ARTIFACT.image and adopted["config"] == CONFIG
        assert adopted["release_install_operation_id"] is None and adopted["region"] == "fixture"
        assert await store.active_runtime(node) == (5, ARTIFACT.version)


@pytest.mark.asyncio
async def test_sqlite_staged_xray_release_adopts_only_after_active_receipt(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'xray-release.db'}")
    try:
        await _exact_install(engine)
    finally:
        await engine.dispose()


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgresql_staged_xray_release_adopts_only_after_active_receipt(postgres_engine):
    await _exact_install(postgres_engine, observe_after_deadline=True)



async def _bind_private_preset(db, node):
    preset = str(uuid4())
    await db.execute(insert(tls_presets).values(
        id=preset, name="Disposable TLS rotation", certificate_pem="fixture-only", encrypted_private_key="unused",
        fingerprint_sha256="b" * 64, subject="synthetic", not_after=datetime.now(UTC), revision=1,
    ))
    await db.execute(insert(agent_tls_bindings).values(node_uuid=node, inbound_tag="fixture-inbound", preset_id=preset))
    await db.commit()
    return preset


async def _rotate(db, preset):
    await db.execute(update(tls_presets).where(tls_presets.c.id == preset).values(revision=2))
    await db.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize("after_dispatch", [False, True])
async def test_certificate_publication_releases_unsent_or_accepts_exact_running_receipt(tmp_path, after_dispatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'xray-tls-race.db'}")
    try:
        node = await _seed(engine)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            preset = await _bind_private_preset(db, node)
            store, use = SqlInstall(db), Install(SqlInstall(db), 100)
            op = await use.prepare(node, 17, 4, "gh:6", ARTIFACT)
            receipt = Report(op.operation_id, "prepared", "c" * 64, ARTIFACT.image, ARTIFACT.version, None,
                             prior_image=PRIOR_IMAGE)
            op = await use.report(node, 4, "prepare", receipt)
            confirmed = await use.confirm(node, op.operation_id, 17, op.fingerprint)
            if after_dispatch:
                await _assert_terminal_after_tls_publication(db, use, confirmed, receipt, preset)
                return
            await _rotate(db, preset)
            assert await use.dispatch(confirmed) is None
            completed = await store.current(node)
            row = await _read(db, node)
            assert completed.phase == "failed" and completed.reason == "certificate_changed" and not completed.dispatched
            assert row["release_install_operation_id"] is None and row["generation"] == row["applied_generation"] == 4
    finally:
        await engine.dispose()


async def _assert_terminal_after_tls_publication(db, use, confirmed, receipt, preset):
    issued, action = await use.dispatch(confirmed)
    assert action == "confirm" and issued.dispatched
    node = issued.baseline.node_uuid
    await _rotate(db, preset)
    measured = replace(receipt, status="running", applied_generation=5, prior_image=None)
    await db.execute(update(agent_tls_bindings).where(agent_tls_bindings.c.node_uuid == node)
                     .values(inbound_tag="fixture-different-inbound"))
    await db.commit()
    with pytest.raises(Conflict, match="baseline_changed"):
        await use.report(node, 4, "confirm", measured)
    await db.execute(update(agent_tls_bindings).where(agent_tls_bindings.c.node_uuid == node)
                     .values(inbound_tag="fixture-inbound"))
    await db.commit()
    completed = await use.report(node, 4, "confirm", measured)
    row = await _read(db, node)
    assert completed.phase == "running" and row["generation"] == 5 and row["config"] == CONFIG
    assert row["release_install_operation_id"] is None
