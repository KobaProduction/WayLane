"""Check direct helper contracts without exposing endpoints or changing the binary protocol."""

import asyncio
from unittest.mock import call, create_autospec
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base
from app.db.models import node_agent_xray_desired
from app.routers.node_registry import (
    XrayDesiredInput,
    XrayReport,
    agent_xray_desired,
    agent_xray_report,
    create_classic_node,
    get_desired_xray,
    set_desired_xray,
)
from app.xray_control.application import XrayAgent
from app.xray_control.domain import AgentDesired, AgentReport, StateConflict
from app.xray_control.ports import AgentExchange


def test_unconfigured_never_hydrates_credentials_or_reads_certificates():
    async def run():
        exchange = create_autospec(AgentExchange, instance=True)
        exchange.desired.return_value = None
        assert await XrayAgent(exchange).desired("synthetic") == {"configured": False}
        assert exchange.mock_calls == [call.desired("synthetic")]

    asyncio.run(run())


def test_effective_projection_uses_hydration_only_in_return_value():
    async def run():
        exchange = create_autospec(AgentExchange, instance=True)
        desired = AgentDesired(1, 0, "deploy", "pin", None, 2, {"synthetic": "public"})
        exchange.desired.return_value = desired
        exchange.compose_config.return_value = {"synthetic": "effective"}
        exchange.certificates.return_value = [{"inbound_tag": "synthetic"}]
        assert await XrayAgent(exchange).desired("synthetic") == {
            "configured": True, "generation": 1, "applied_generation": 0, "action": "deploy",
            "image_version": "pin", "config": {"synthetic": "effective"}, "region": None,
            "tls_certificates": [{"inbound_tag": "synthetic"}],
        }
        assert exchange.mock_calls == [
            call.desired("synthetic"), call.compose_config("synthetic", desired), call.certificates("synthetic"),
        ]
        assert desired.saved_config == {"synthetic": "public"}

    asyncio.run(run())


def test_stale_report_does_not_write_and_keeps_distinct_direct_report_policy():
    async def run():
        exchange = create_autospec(AgentExchange, instance=True)
        service = XrayAgent(exchange)
        exchange.previous_report.return_value = (2, 1)
        with pytest.raises(StateConflict, match="Stale Xray desired generation"):
            await service.report(AgentReport("n", 1, "running", None))
        assert exchange.mock_calls == [call.lock(), call.previous_report("n")]
        exchange.reset_mock()
        report = AgentReport("n", 2, "requires_restart", "not an error")
        exchange.record_and_commit.return_value = True
        assert await service.report(report) == {"accepted": True, "generation": 2}
        assert exchange.mock_calls == [
            call.lock(), call.previous_report("n"), call.record_and_commit(report, 2, None),
        ]

    asyncio.run(run())


def test_direct_helpers_check_credentials_and_preserve_report_sql_contract(tmp_path):
    async def run():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'direct-agent.db'}")
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            async with sessions() as db:
                reg = await create_classic_node(db, _=object())
                node, secret = UUID(reg["node_uuid"]), reg["node_token"]
                assert await agent_xray_desired(node, secret, db) == {"configured": False}
                config = {"inbounds": [], "outbounds": []}
                await set_desired_xray(node, XrayDesiredInput(action="deploy", config=config), db=db, _=object())
                with pytest.raises(HTTPException) as denied:
                    await agent_xray_desired(node, "bad", db)
                assert denied.value.status_code == 401
                with pytest.raises(HTTPException) as denied:
                    await agent_xray_report(XrayReport(node_uuid=node, generation=1, status="running"), "bad", db)
                assert denied.value.status_code == 401
                assert (await agent_xray_desired(node, secret, db))["config"] == config
                first = XrayReport(node_uuid=node, generation=1, status="requires_restart")
                assert await agent_xray_report(first, secret, db) == {"accepted": True, "generation": 1}
                await set_desired_xray(node, XrayDesiredInput(action="restart"), db=db, _=object())
                with pytest.raises(HTTPException) as stale:
                    await agent_xray_report(first, secret, db)
                assert stale.value.status_code == 409
                await db.rollback()
                message = "x" * 280
                error = XrayReport(node_uuid=node, generation=2, status="error", error=message)
                assert await agent_xray_report(error, secret, db) == {"accepted": True, "generation": 2}
                status = await get_desired_xray(node, db=db, _=object())
                assert status["applied_generation"] == 1 and status["last_error"] == message
                assert "config" not in status and "tls_certificates" not in status
        finally:
            await engine.dispose()

    asyncio.run(run())


def test_legacy_direct_xray_cannot_read_or_ack_manual_sync(tmp_path):
    async def run():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'direct-manual-sync.db'}")
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            async with sessions() as db:
                reg = await create_classic_node(db, _=object())
                node, secret = UUID(reg["node_uuid"]), reg["node_token"]
                config = {"inbounds": [], "outbounds": []}
                await set_desired_xray(node, XrayDesiredInput(action="deploy", config=config), db=db, _=object())
                table = node_agent_xray_desired
                await db.execute(table.update().where(table.c.node_uuid == str(node)).values(
                    generation=2, applied_generation=1, action="sync_users", runtime_status="pending",
                ))
                await db.commit()
                with pytest.raises(HTTPException) as deliver:
                    await agent_xray_desired(node, secret, db)
                assert deliver.value.status_code == 409
                with pytest.raises(HTTPException) as acknowledge:
                    await agent_xray_report(XrayReport(node_uuid=node, generation=2, status="running"), secret, db)
                assert acknowledge.value.status_code == 409
                row = (await db.execute(table.select())).mappings().one()
                assert (row["runtime_status"], row["applied_generation"]) == ("pending", 1)
        finally:
            await engine.dispose()

    asyncio.run(run())
