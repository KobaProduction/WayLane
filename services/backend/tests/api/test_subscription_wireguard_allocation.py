"""UUID-first WireGuard provisioner, subnet bounds and pool reuse acceptance."""

import asyncio
from datetime import UTC, datetime
from uuid import UUID, uuid4

from cryptography.fernet import Fernet
from sqlalchemy import select

from app.core_configs_catalog.adapters.tunnel_grants import tunnel_grants
from app.core_runtime.adapters.keypair import generate_wireguard_keypair, get_wireguard_public_key
from app.db.models import Subscription, node_agent_blazecore_profiles as profiles
from tests.api import TestSession, client
from tests.api.helpers import auth_headers, create_core, create_group, delete_core, delete_group, unique_name
from tests.api.wireguard_runtime import install_native, remove_native
from tests.wireguard_fixtures import xray_wireguard


def _wg_config(interface_name: str, address: list[str], port: int = 51820) -> dict:
    private_key, _ = generate_wireguard_keypair()
    return xray_wireguard(interface_name, private_key, address, port=port)


def _new_wg_core(access_token: str, name: str, subnet: list[str], *, port: int = 51820) -> dict:
    return create_core(
        access_token,
        name=unique_name("wg_core"),
        config=_wg_config(name, subnet, port),
        type="xray",
        fallbacks=[],
    )


def test_wireguard_core_subnet_validation_remains_independent_of_subscription_uuidentity(access_token):
    headers = auth_headers(access_token)
    missing = client.post(
        "/api/core",
        headers=headers,
        json={
            "name": unique_name("wg_missing"),
            "type": "xray",
            "exclude_inbound_tags": [],
            "fallbacks_inbound_tags": [],
            "config": _wg_config(unique_name("wg_missing_interface"), ["invalid"]),
        },
    )
    assert missing.status_code == 400, missing.text
    assert "valid IP addresses or CIDRs" in missing.json()["detail"]
    outside = _new_wg_core(access_token, unique_name("wg_outside"), ["192.168.5.1/24"])
    inside = _new_wg_core(access_token, unique_name("wg_base"), ["10.77.0.1/24"])
    try:
        for subnet in (["10.77.0.129/25"], ["10.77.0.5/23"]):
            overlapping = client.post(
                "/api/core",
                headers=headers,
                json={
                    "name": unique_name("wg_overlap"),
                    "type": "xray",
                    "exclude_inbound_tags": [],
                    "fallbacks_inbound_tags": [],
                    "config": _wg_config(unique_name("wg_overlap_interface"), subnet),
                },
            )
            assert overlapping.status_code == 400, overlapping.text
            assert "overlaps" in overlapping.json()["detail"]
        twin = _new_wg_core(access_token, unique_name("wg_twin"), ["10.77.0.5/24"], port=51822)
        delete_core(access_token, twin["id"])
    finally:
        delete_core(access_token, inside["id"])
        delete_core(access_token, outside["id"])


def test_uuid_subscription_wireguard_pool_reuses_freed_peer_without_changing_entitlement(access_token):
    name = unique_name("wg_subscription_pool")
    core = _new_wg_core(access_token, name, ["10.88.0.1/24"])
    group = create_group(access_token, inbound_tags=[name])
    headers = auth_headers(access_token)
    uuids = [str(uuid4()) for _ in range(3)]
    created: list[str] = []

    async def stored(sid: str) -> tuple[dict, str]:
        async with TestSession() as db:
            subscription = (await db.execute(select(Subscription).where(Subscription.uuid == UUID(sid)))).scalar_one()
            return dict(subscription.proxy_settings["wireguard"]), subscription.entitlement

    try:
        for sid in uuids[:2]:
            response = client.post(
                "/api/subscriptions", headers=headers, json={"uuid": sid, "group_ids": [group["id"]]}
            )
            assert response.status_code == 201, response.text
            created.append(sid)
        first, first_entitlement = asyncio.run(stored(uuids[0]))
        second, second_entitlement = asyncio.run(stored(uuids[1]))
        assert first_entitlement == second_entitlement == "payment_required"
        assert first["peer_ips"] == ["10.88.0.2/32"]
        assert second["peer_ips"] == ["10.88.0.3/32"]
        assert first["public_key"] == get_wireguard_public_key(first["private_key"])
        assert second["public_key"] == get_wireguard_public_key(second["private_key"])

        removed = client.delete(f"/api/subscriptions/{uuids[0]}", headers=headers)
        assert removed.status_code == 204, removed.text
        created.remove(uuids[0])
        response = client.post(
            "/api/subscriptions", headers=headers, json={"uuid": uuids[2], "group_ids": [group["id"]]}
        )
        assert response.status_code == 201, response.text
        created.append(uuids[2])
        reused, entitlement = asyncio.run(stored(uuids[2]))
        assert reused["peer_ips"] == first["peer_ips"]
        assert entitlement == "payment_required"
    finally:
        for sid in created:
            client.delete(f"/api/subscriptions/{sid}", headers=headers)
        delete_group(access_token, group["id"])
        delete_core(access_token, core["id"])


def _device_feed(token, device):
    return client.get(f"/sub/{token}", headers={"X-HWID": device, "User-Agent": "TestClient/links"})


def _identity(response):
    from urllib.parse import parse_qs, urlsplit

    assert response.status_code == 200
    parsed = [urlsplit(line) for line in response.text.splitlines() if line.startswith("wireguard://")]
    assert len(parsed) == 2
    assert parsed[0].username == parsed[1].username
    return parsed[0].username, parse_qs(parsed[0].query)["address"][0]


def _assert_mixed_feed(token, sid, headers, access_token, group):
    tag = unique_name("vless_mixed")
    core = create_core(access_token, fallbacks=[], config={
        "inbounds": [{"tag": tag, "protocol": "vless", "port": 2345, "settings": {"decryption": "none"}}],
        "outbounds": [{"tag": "direct", "protocol": "freedom"}],
    })
    path = f"/api/subscriptions/{sid}"
    host = client.post("/api/host", headers=headers, json={
        "remark": tag, "inbound_tag": tag, "address": ["external.example.com"], "port": 443, "priority": 3,
    }).json()

    def assign(tags):
        body = {"name": group["name"], "inbound_tags": tags}
        result = client.put(f"/api/group/{group['id']}", headers=headers, json=body)
        assert result.status_code == 200, result.json().get("detail")

    try:
        assign([*group["inbound_tags"], tag])
        clash = client.get(f"/sub/{token}", headers={"X-HWID": "clash-no-fallback", "User-Agent": "TestClient/clash"})
        assert clash.status_code == 403
        assert len(client.get(f"{path}/devices", headers=headers).json()["devices"]) == 4
        response = _device_feed(token, "mixed-only")
        assert response.status_code == 200
        assert "vless://" in response.text and "wireguard://" not in response.text
        assert "wireguard://" in _device_feed(token, "1").text
        assign([])
        rows = client.get(f"{path}/devices", headers=headers).json()["devices"]
        assert rows and all(not row["wireguard_addresses"] and not row["wireguard_public_key"] for row in rows)
    finally:
        client.delete(f"/api/host/{host['id']}", headers=headers)
        delete_core(access_token, core["id"])


def _assert_device_leases(token, sid, headers, first):
    devices = f"/api/subscriptions/{sid}/devices"
    identities = [_identity(first), *[_identity(_device_feed(token, str(index))) for index in range(1, 4)]]
    assert len({key for key, _ in identities}) == 4
    assert [ip for _, ip in identities] == [f"10.55.0.{i}/32" for i in (2, 3, 4, 6)]
    assert _identity(_device_feed(token, "1")) == identities[1]
    assert _device_feed(token, "extra").status_code == 403
    registered = client.get(devices, headers=headers).json()["devices"]
    from urllib.parse import unquote

    assert len(registered) == 4
    expected = {get_wireguard_public_key(unquote(key)) for key, _ in identities}
    assert {d["wireguard_public_key"] for d in registered} == expected
    assert all("key_seed" not in d and "private_key" not in d for d in registered)
    assert {d["wireguard_addresses"][0] for d in registered} == {ip for _, ip in identities}
    assert client.delete(f"{devices}/1", headers=headers).is_success
    key, address = _identity(_device_feed(token, "extra"))
    assert key != identities[1][0] and address == identities[1][1]
    assert client.post(f"{devices}/reset", headers=headers).json()["count"] == 4
    assert _identity(_device_feed(token, f"qa-{sid}"))[0] != identities[0][0]


async def _assert_issued_peers(nodes, response):
    from urllib.parse import unquote

    private, address = _identity(response)
    public = get_wireguard_public_key(unquote(private))
    async with TestSession() as db:
        for node, _ in nodes:
            query = select(profiles).where(profiles.c.node_uuid == node)
            profile = (await db.execute(query)).mappings().one()
            grants = await tunnel_grants(db, profile, datetime.now(UTC))
            assert [(peer["public_key"], peer["allowed_ips"]) for peer in grants] == [(public, [address])]


def test_shared_wireguard_cidr_uses_one_peer_address_in_uuid_subscription_links(access_token, core_sync_headers, monkeypatch):
    """Multiple WireGuard interfaces sharing one subnet must not allocate duplicate client addresses."""
    from urllib.parse import parse_qs, urlsplit

    headers = auth_headers(access_token)
    first_name = unique_name("wg_shared_primary")
    second_name = unique_name("wg_shared_secondary")
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    nodes = []
    hosts: list[int] = []
    group = None
    sid = str(uuid4())
    created = False
    try:
        nodes.append(asyncio.run(install_native(first_name, 51820, "10.55.0.1/24")))
        nodes.append(asyncio.run(install_native(second_name, 51821, "10.55.0.5/24")))
        for index, (name, port) in enumerate(((first_name, 51820), (second_name, 51821))):
            response = client.post(
                "/api/host",
                headers=headers,
                json={
                    "remark": unique_name(f"wg_shared_host_{index}"),
                    "address": [f"198.51.100.{31 + index}"],
                    "port": port,
                    "inbound_tag": name,
                    "priority": index + 1,
                },
            )
            assert response.status_code == 201, response.text
            hosts.append(response.json()["id"])
        group = create_group(access_token, inbound_tags=[first_name, second_name])
        response = client.post("/api/subscriptions", headers=headers, json={"uuid": sid, "group_ids": [group["id"]], "device_limit": 8})
        assert response.status_code == 201, response.text
        created = True
        assert response.json()["entitlement"] == "payment_required"
        enabled = client.put(
            f"/api/subscriptions/{sid}/entitlement",
            headers=core_sync_headers,
            json={"entitlement": "active", "revision": 1},
        )
        assert enabled.status_code == 200, enabled.text
        link = client.get(f"/api/subscriptions/{sid}/link", headers=headers)
        assert link.status_code == 200, link.text
        token = link.json()["url"].split("/sub/", 1)[-1]
        formats = client.get(f"/sub/{token}", headers={"X-HWID": f"qa-{sid}", "User-Agent": "TestClient/links"})
        assert formats.status_code == 200, formats.text
        addresses = [
            parse_qs(urlsplit(line).query)["address"]
            for line in formats.text.splitlines()
            if line.startswith("wireguard://")
        ]
        assert addresses == [["10.55.0.2/32"], ["10.55.0.2/32"]]
        asyncio.run(_assert_issued_peers(nodes, formats))
        _assert_device_leases(token, sid, headers, formats)
        for index in range(1, 4):
            _identity(_device_feed(token, str(index)))
        _assert_mixed_feed(token, sid, headers, access_token, group)
    finally:
        if created:
            client.delete(f"/api/subscriptions/{sid}", headers=headers)
        if group is not None:
            delete_group(access_token, group["id"])
        for host_id in hosts:
            client.delete(f"/api/host/{host_id}", headers=headers)
        asyncio.run(remove_native(nodes))
