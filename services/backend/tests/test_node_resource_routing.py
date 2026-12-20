"""Use the existing saved Xray Core Editor routing for autonomous Agents."""
import asyncio
import json
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base
from app.db.models import CoreConfig, CoreType
from app.routers.node_registry import (
    EditorRoutingInput,
    XrayDesiredInput,
    XrayReport,
    agent_xray_desired,
    agent_xray_report,
    create_classic_node,
    get_desired_xray,
    set_desired_xray,
    sync_editor_routing,
)
from app.routers.node_xray_resources import replace_routing


def qa_config():
    return {"inbounds": [{"tag": "qa-in", "protocol": "socks", "port": 18443,
                           "settings": {"accounts": [{"user": "dev", "pass": "synthetic"}]}}],
            "outbounds": [{"tag": "direct", "protocol": "freedom"}],
            "routing": {"domainStrategy": "AsIs", "rules": []}}


def test_routing_replacement_preserves_all_other_editor_fields():
    raw = qa_config()
    changed = replace_routing(raw, {
        "domainStrategy": "IPIfNonMatch",
        "rules": [{"type": "field", "domain": ["domain:example.invalid"], "outboundTag": "direct"}]})
    assert changed["inbounds"] == raw["inbounds"]
    assert changed["outbounds"] == raw["outbounds"]
    assert raw["routing"]["rules"] == []
    with pytest.raises(ValueError):
        replace_routing(raw, {"rules": "not-a-list"})


def test_saved_routing_editor_reaches_private_agent_desired_state(tmp_path):
    async def run():
        engine=create_async_engine("sqlite+aiosqlite:///"+str(tmp_path/"qa.db"))
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions=async_sessionmaker(engine,expire_on_commit=False)
        try:
            async with sessions() as db:
                agent=await create_classic_node(db=db, _=object())
                uuid=UUID(agent["node_uuid"])
                await set_desired_xray(uuid,XrayDesiredInput(action="deploy",config=qa_config()),db=db,_=object())
                await agent_xray_report(XrayReport(node_uuid=uuid,generation=1,status="running"),
                                        x_node_secret=agent["node_token"],db=db)
                config=qa_config()
                config["routing"]={"domainStrategy":"IPIfNonMatch","rules":[{
                    "type":"field","domain":["domain:example.invalid"],"outboundTag":"direct"}]}
                core=CoreConfig(name="qa-editor",config=config,type=CoreType.xray)
                db.add(core)
                await db.commit()
                result=await sync_editor_routing(uuid,EditorRoutingInput(core_id=core.id,expected_generation=1),db=db,_=object())
                assert result["generation"]==2
                with pytest.raises(HTTPException) as stale:
                    await sync_editor_routing(uuid,EditorRoutingInput(core_id=core.id,expected_generation=1),db=db,_=object())
                assert stale.value.status_code==409
                desired=await agent_xray_desired(uuid,x_node_secret=agent["node_token"],db=db)
                assert desired["config"]["routing"]==config["routing"]
                assert desired["config"]["inbounds"]==qa_config()["inbounds"]
                public=await get_desired_xray(uuid,db=db,_=object())
                assert "config" not in public and "tls_certificates" not in public
        finally:
            await engine.dispose()
    asyncio.run(run())


def test_tls_preset_in_configuration_keeps_key_out_of_admin_api(tmp_path, monkeypatch):
    import uuid as uuidlib
    from datetime import UTC, datetime, timedelta

    from cryptography.fernet import Fernet
    from sqlalchemy import insert

    from app.db.tls import tls_presets
    from app.routers.node_registry import revoke
    from app.tls_material.adapters.vault import encrypt_private_key
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    async def run():
        engine=create_async_engine("sqlite+aiosqlite:///"+str(tmp_path/"qa-tls.db"))
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions=async_sessionmaker(engine,expire_on_commit=False)
        try:
            async with sessions() as db:
                agent=await create_classic_node(db=db, _=object())
                uid=UUID(agent["node_uuid"])
                config=qa_config()
                config["inbounds"][0]["listen"] = "127.0.0.1"
                config["inbounds"].append({
                    "tag":"qa-tls", "protocol":"vless", "port":18444,
                    "settings":{"decryption":"none","clients":[]},
                    "streamSettings":{"security":"tls","tlsSettings":{}}})
                preset_id=str(uuidlib.uuid4())
                secret="synthetic-private-key-for-data-flow-test"
                # Direct insert is a persistence-layer fixture only:
                # the public TLS preset API separately validates real X.509 pairs.
                await db.execute(insert(tls_presets).values(
                    id=preset_id,name="unit-test-only",certificate_pem="synthetic-public-cert",
                    encrypted_private_key=encrypt_private_key(secret),
                    fingerprint_sha256="a"*64,subject="CN=test.invalid",
                    not_after=datetime.now(UTC)+timedelta(days=1),revision=1))
                await db.commit()
                config["inbounds"][-1]["streamSettings"]["tlsSettings"]["certificates"] = [
                    {"waylaneTlsPresetId": preset_id},
                ]
                from app.routers.node_registry import EditorCoreDeployInput, deploy_editor_core

                with pytest.raises(HTTPException) as raw:
                    await set_desired_xray(uid, XrayDesiredInput(action="deploy", config=config), db=db, _=object())
                assert raw.value.status_code in {400, 422}
                await db.rollback()
                core = CoreConfig(name="TLS", config=config, type=CoreType.xray)
                from app.db.models import node_agent_registrations as registry

                db.add(core)
                await db.execute(registry.update().where(registry.c.node_uuid == str(uid)).values(
                    capabilities=["xray.protobuf.binary"],
                ))
                await db.commit()
                await deploy_editor_core(uid, EditorCoreDeployInput(core_id=core.id, expected_generation=0),
                                         db=db, _=object(), __=object())
                assert secret not in str(await get_desired_xray(uid,db=db,_=object()))
                with pytest.raises(HTTPException) as old_node:
                    await agent_xray_desired(uid, x_node_secret=agent["node_token"], db=db)
                assert old_node.value.status_code == 409
                await db.execute(registry.update().where(registry.c.node_uuid == str(uid)).values(
                    capabilities=["xray.protobuf.binary", "xray.private-tls.v1"],
                ))
                await db.commit()
                material=await agent_xray_desired(uid,x_node_secret=agent["node_token"],db=db)
                assert "tls_certificates" not in material
                pair = material["config"]["inbounds"][-1]["streamSettings"]["tlsSettings"]["certificates"][0]
                assert pair == {"certificate": ["synthetic-public-cert"], "key": [secret]}
                assert secret not in str(await get_desired_xray(uid,db=db,_=object()))
                with pytest.raises(HTTPException) as denied:
                    await agent_xray_desired(uid,x_node_secret="wrong",db=db)
                assert denied.value.status_code==401
                await revoke(uid,db=db,_=object())
                with pytest.raises(HTTPException) as revoked:
                    await agent_xray_desired(uid,x_node_secret=agent["node_token"],db=db)
                assert revoked.value.status_code==403
        finally:
            await engine.dispose()
    asyncio.run(run())


def test_node_registry_has_no_tls_assignment_routes():
    from app.routers.node_registry import node_registry_router
    assert not any("/tls" in getattr(route, "path", "") for route in node_registry_router.routes)


@pytest.mark.asyncio
async def test_xray_private_tls_requires_current_session_capability(monkeypatch):
    from unittest.mock import AsyncMock, Mock

    from app.node_binary_transport import adapters as binary
    from app.xray_resources import adapters as resources

    config = qa_config()
    config["inbounds"][0]["streamSettings"] = {
        "security": "tls", "tlsSettings": {"certificates": [{"key": ["synthetic"], "certificate": ["pair"]}]},
    }
    exchange = Mock(compose_config=AsyncMock(return_value=config))
    session = binary.AgentBinarySession("test", "synthetic", xray_exchange=lambda _: exchange)
    row = {
        "generation": 1, "applied_generation": 0, "action": "deploy", "image_version": "26.10.21",
        "region": None, "source_core_id": None, "config": config,
    }
    monkeypatch.setattr(resources, "materialize_node_xray_config", AsyncMock(return_value=config))
    monkeypatch.setattr(binary, "managed_inbound_tags", AsyncMock(return_value=["qa-in"]))
    monkeypatch.setattr(binary.switching, "add_candidate", AsyncMock(return_value=True))
    assert not session._may_publish_xray(row, 1)
    session._session_capabilities = {"xray.protobuf.binary", binary.core_commands.PREPARE}
    prepare = {"operation": "prepare", "engine": "xray"}
    with pytest.raises(ValueError, match="private Xray TLS"):
        await session._prepare_xray_desired(None, row)
    for action in ("enable", "sync_users"):
        with pytest.raises(ValueError, match="private Xray TLS"):
            await session._subscription_projection(None, row, action)
    assert not await session._prepare_grant(None, prepare, {"config": config})
    assert session.outgoing.empty()
    session._session_capabilities.add("xray.private-tls.v1")
    assert session._may_publish_xray({**row, "runtime_status": "pending"}, 1)
    assert await session._prepare_grant(None, prepare, {"config": config})
    assert (await session._prepare_xray_desired(None, row))["config"] == config


def test_private_tls_detection_includes_inactive_inline_keys_and_pending_presets():
    from app.tls_material.adapters.xray import supports_private_tls

    for item in ({"key": ["private"]}, {"waylaneTlsPresetId": "fixture"}):
        stream = {"tlsSettings": {"certificates": [item]}}
        config = {"inbounds": [{"streamSettings": stream}]}
        assert not supports_private_tls(config, set())
        assert not supports_private_tls(json.dumps(config), set())
    assert supports_private_tls(qa_config(), set())
