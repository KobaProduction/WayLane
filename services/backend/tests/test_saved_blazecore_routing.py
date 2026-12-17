"""Safe ingress-to-egress linking in encrypted saved native BlazeCore documents."""

import asyncio
import json
from uuid import UUID

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_native_gate.adapters.document import BlazeNativeEditorInput, decode_native_entries
from app.core_configs_catalog.adapters import editor as application, repository
from app.core_configs_catalog.domain import linked_native_route, public_native_routes
from app.db.base import Base
from app.db.models import blazecore_saved_configs, node_agent_blazecore_profiles
from app.routers.saved_core_configs import NativeRouteLinkInput, list_blazecore_routing_links
from app.tls_material.adapters.vault import encrypt_private_key


def native_route_fixture() -> list[dict]:
    return [
        {
            "name": "wg-inbound", "address": "0.0.0.0:51820", "transport": "udp",
            "protocol": {
                "type": "wireguard", "private_key": "synthetic-private-key",
                "addresses": ["10.77.0.1/32"],
                "peers": [{"public_key": "synthetic-peer", "allowed_ips": ["10.77.0.2/32"]}],
            },
            "rules": [{"masks": ["10.77.0.0/24"], "action": "allow"}],
        },
        {
            "client_group": "reality-egress", "type": "selector", "default": "edge-a",
            "client_chains": [{"chain": [{
                "name": "edge-a", "address": "example.org:443",
                "protocol": {"type": "reality", "public_key": "synthetic-reality-public",
                             "sni_hostname": "example.org",
                             "protocol": {"type": "vless", "user_id": "550e8400-e29b-41d4-a716-446655440000"}},
            }]}],
        },
        {
            "client_group": "wg-egress", "client_chains": [{"chain": [{
                "address": "vpn.example.org:51820",
                "protocol": {"type": "wireguard", "private_key": "synthetic-outbound-private",
                             "public_key": "synthetic-outbound-public", "traffic": "raw_ip"},
            }]}],
        },
        {
            "name": "complex-rule", "address": "127.0.0.1:31080",
            "protocol": {"type": "socks", "username": "secret-user", "password": "secret-password"},
            "rules": [
                {"conditions": {"domain_keyword": ["example"]}, "action": "block"},
                {"conditions": {"any_destination": True}, "action": "allow",
                 "client_chain": {"protocol": {"type": "direct"}}},
            ],
        },
    ]


def test_native_projection_is_secret_free_and_cross_protocol():
    entries = native_route_fixture()
    public = public_native_routes(entries)
    assert [group["name"] for group in public["groups"]] == ["reality-egress", "wg-egress"]
    assert public["groups"][0]["protocols"] == ["reality", "vless"]
    assert public["groups"][1]["protocols"] == ["wireguard"]
    assert public["inbounds"][0] == {
        "name": "wg-inbound", "protocol": "wireguard", "editable": True,
        "mode": "unassigned", "group_name": None, "missing_group": False,
    }
    assert public["inbounds"][1]["editable"] is False
    assert public["inbounds"][1]["mode"] == "custom"
    for private in ("synthetic-private-key", "synthetic-outbound-private", "synthetic-reality-public",
                    "secret-password", "vpn.example.org", "example.org:443"):
        assert private not in str(public)


def test_native_relink_preserves_wireguard_masks_and_complex_rules():
    source = native_route_fixture()
    linked = linked_native_route(source, "wg-inbound", "group", "reality-egress")
    assert linked[0]["rules"] == [{
        "masks": ["10.77.0.0/24"], "action": "allow", "client_chain": "reality-egress",
    }]
    assert source[0]["rules"] == [{"masks": ["10.77.0.0/24"], "action": "allow"}]
    assert linked[1:] == source[1:]
    assert BlazeNativeEditorInput(expected_generation=1, expected_revision=0, entries=linked).entries == linked
    assert public_native_routes(linked)["inbounds"][0]["group_name"] == "reality-egress"
    back = linked_native_route(linked, "wg-inbound", "direct", None)
    assert back[0]["rules"][0]["client_chain"] == {"protocol": {"type": "direct"}}
    assert back[1:] == source[1:]


def test_native_relink_rejects_missing_groups_ambiguous_routes_and_invalid_shapes():
    entries = native_route_fixture()
    for mode, name in [("group", None), ("group", "not-a-group"), ("direct", "reality-egress"), ("custom", None)]:
        with pytest.raises(ValueError):
            linked_native_route(entries, "wg-inbound", mode, name)
    for inbound in ("complex-rule", "not-a-listener", "reality-egress"):
        with pytest.raises(ValueError, match="editable single allow rule"):
            linked_native_route(entries, inbound, "group", "reality-egress")
    for invalid in [
        {"expected_revision": "1", "mode": "group", "group_name": "reality-egress"},
        {"expected_revision": 1, "mode": "group", "group_name": "a", "arbitrary": "bad"},
        {"expected_revision": 1, "mode": "another", "group_name": "reality-egress"},
    ]:
        with pytest.raises(ValidationError):
            NativeRouteLinkInput(**invalid)


def test_saved_route_link_is_cas_encrypted_and_never_touches_node(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'routes.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await application.create_saved_configuration(db, "Native routing fixtures")
                config_id = saved["id"]
                native = native_route_fixture()
                await db.execute(update(blazecore_saved_configs).where(
                    blazecore_saved_configs.c.id == config_id,
                ).values(encrypted_native_config=encrypt_private_key(json.dumps(native))))
                await db.commit()
                visible = await application.list_saved_native_routes(db, config_id)
                assert visible["revision"] == 1 and len(visible["groups"]) == 2
                assert "synthetic-private-key" not in str(visible)
                async_result = await list_blazecore_routing_links(UUID(config_id), db)
                assert async_result == visible
                saved_link = await application.update_saved_native_route(
                    db, config_id, 1, "wg-inbound", "group", "reality-egress",
                )
                assert saved_link["revision"] == 2
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await application.update_saved_native_route(db, config_id, 1, "wg-inbound", "direct", None)
                with pytest.raises(ValueError, match="editable"):
                    await application.update_saved_native_route(db, config_id, 2, "complex-rule", "direct", None)
                await db.rollback()
                row = await repository.saved_row(db, config_id)
                assert "synthetic-private-key" not in row["encrypted_native_config"]
                saved_native = decode_native_entries(row["encrypted_native_config"])
                assert saved_native[0]["rules"][0]["client_chain"] == "reality-egress"
                assert saved_native[1:] == native[1:]
                assert (await db.execute(select(node_agent_blazecore_profiles))).all() == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())
