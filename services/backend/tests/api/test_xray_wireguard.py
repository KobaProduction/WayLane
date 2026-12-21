import asyncio
from copy import deepcopy
from uuid import UUID

import pytest
from sqlalchemy import select

from app.core_runtime.adapters.keypair import generate_wireguard_keypair
from app.db.models import Subscription
from tests.api import TestSession, client
from tests.api.helpers import (
    auth_headers,
    create_core,
    create_group,
    delete_core,
    delete_group,
    get_inbound_details,
    unique_name,
)
from tests.wireguard_fixtures import xray_wireguard


def test_explicit_wireguard_without_host_denies_before_device_events(
    access_token, active_subscription_factory, monkeypatch,
):
    from unittest.mock import AsyncMock

    from app.subscription.adapters import public_feed

    subscription = active_subscription_factory(group_ids=[])
    admission = AsyncMock()
    monkeypatch.setattr(public_feed, "admit_device", admission)
    response = client.get(subscription["url"], headers={"X-HWID": "missing-host", "User-Agent": "TestClient/wireguard"})
    assert response.status_code == 503
    admission.assert_not_awaited()
    devices = client.get(f"/api/subscriptions/{subscription['uuid']}/devices", headers=auth_headers(access_token))
    assert devices.json()["devices"] == []


def test_xray_wireguard_lifecycle_preserves_other_native_allocations(access_token, active_subscription_factory):
    """Native WireGuard IP allocation stays stable when another Xray/WG core changes."""
    headers = auth_headers(access_token)
    secret, _ = generate_wireguard_keypair()
    prior_tag, xray_tag = unique_name("prior_wg"), unique_name("xray_wg")
    prior = create_core(access_token, config=xray_wireguard(prior_tag, secret, ["10.91.0.1/24"]))
    prior_group = create_group(access_token, inbound_tags=[prior_tag])
    prior_subscription = active_subscription_factory(group_ids=[prior_group["id"]])
    xray = create_core(access_token, config=xray_wireguard(xray_tag, secret, ["10.92.0.1/24", "fd92::1/64"], port=51821, mtu=1380))
    xray_group = create_group(access_token, inbound_tags=[xray_tag])
    subscription = active_subscription_factory(group_ids=[prior_group["id"], xray_group["id"]])

    async def _wg_settings(subscription_uuid: str) -> dict:
        async with TestSession() as db:
            sub = (await db.scalars(select(Subscription).where(Subscription.uuid == UUID(subscription_uuid)))).one()
            return dict(sub.proxy_settings.get("wireguard") or {})

    prior_settings = asyncio.run(_wg_settings(prior_subscription["uuid"]))
    host = client.post(
        "/api/host",
        headers=headers,
        json={
            "remark": "Xray WG",
            "address": ["198.51.100.20"],
            "inbound_tag": xray_tag,
            "priority": 1,
        },
    )
    try:
        assert host.status_code == 201, host.text
        wg = asyncio.run(_wg_settings(subscription["uuid"]))
        assert wg["peer_ips"] == ["10.91.0.3/32", "10.92.0.2/32", "fd92::2/128"]
        detail = next(item for item in get_inbound_details(access_token) if item["tag"] == xray_tag)
        assert detail["protocol"] == "wireguard"
        assert detail["network"] == "udp"

        for driver in ("links", "wireguard"):
            response = client.get(subscription['url'], headers={"X-HWID": "format-test-device", "User-Agent": f"TestClient/{driver}"})
            assert response.status_code == 503
        devices = client.get(f"/api/subscriptions/{subscription['uuid']}/devices", headers=headers)
        assert devices.json()["devices"] == []

        # Moving the Xray subnet must not mutate other native WireGuard allocation.
        config = deepcopy(xray["config"])
        config["inbounds"][0]["settings"]["address"] = ["10.93.0.1/24"]
        payload = {
            "name": xray["name"],
            "type": "xray",
            "config": config,
            "exclude_inbound_tags": [],
            "fallbacks_inbound_tags": [],
        }
        response = client.put(f"/api/core/{xray['id']}", headers=headers, json=payload, params={"restart_nodes": False})
        assert response.status_code == 200, response.text
        updated = asyncio.run(_wg_settings(subscription["uuid"]))
        assert updated["peer_ips"] == ["10.91.0.3/32", "10.93.0.2/32"]
        assert updated["private_key"] == wg["private_key"]

        # Excluding/restoring one inbound never consumes the other native peer again.
        payload["exclude_inbound_tags"] = [xray_tag]
        response = client.put(f"/api/core/{xray['id']}", headers=headers, json=payload, params={"restart_nodes": False})
        assert response.status_code == 200, response.text
        assert asyncio.run(_wg_settings(subscription["uuid"]))["peer_ips"] == ["10.91.0.3/32"]
        payload["exclude_inbound_tags"] = []
        response = client.put(f"/api/core/{xray['id']}", headers=headers, json=payload, params={"restart_nodes": False})
        assert response.status_code == 200, response.text
        delete_core(access_token, xray["id"])
        xray = None
        assert asyncio.run(_wg_settings(subscription["uuid"]))["peer_ips"] == ["10.91.0.3/32"]
        assert asyncio.run(_wg_settings(prior_subscription["uuid"])) == prior_settings
    finally:
        client.delete(f"/api/subscriptions/{subscription['uuid']}", headers=headers)
        client.delete(f"/api/subscriptions/{prior_subscription['uuid']}", headers=headers)
        delete_group(access_token, xray_group["id"])
        delete_group(access_token, prior_group["id"])
        if host.status_code == 201:
            client.delete(f"/api/host/{host.json()['id']}", headers=headers)
        if xray:
            delete_core(access_token, xray["id"])
        delete_core(access_token, prior["id"])


@pytest.mark.parametrize("addresses", [[], None, ["10.95.0.1"], ["10.95.0.1/32"]])
def test_xray_core_with_unmanaged_wireguard_inbound_saves(access_token, addresses):
    secret, _ = generate_wireguard_keypair()
    tag = unique_name("xray_wg_unmanaged")
    core = create_core(access_token, config=xray_wireguard(tag, secret, addresses))
    try:
        response = client.get("/api/inbounds", headers=auth_headers(access_token))
        assert response.status_code == 200, response.text
        assert tag not in response.json()
    finally:
        delete_core(access_token, core["id"])


def test_wireguard_overlap_validation_across_native_cores(access_token):
    secret, _ = generate_wireguard_keypair()
    first = create_core(
        access_token,
        config=xray_wireguard(unique_name("wg_first"), secret, ["10.94.0.1/24"]),
    )
    try:
        config = xray_wireguard(unique_name("wg_second"), secret, ["10.94.0.5/25"])
        response = client.post(
            "/api/core",
            headers=auth_headers(access_token),
            json={
                "name": unique_name("overlap"),
                "type": "xray",
                "config": config,
                "exclude_inbound_tags": [],
                "fallbacks_inbound_tags": [],
            },
        )
        assert response.status_code == 400, response.text
        assert "overlaps" in response.text
        config = xray_wireguard(unique_name("wg_shared"), secret, ["10.94.0.5/24"])
        shared = create_core(access_token, config=config)
        delete_core(access_token, shared["id"])
    finally:
        delete_core(access_token, first["id"])


def test_wireguard_edit_excludes_its_own_previous_pool(access_token):
    secret, _ = generate_wireguard_keypair()
    tag = unique_name("xray_wg_edit")
    core = create_core(
        access_token, type="xray", config=xray_wireguard(tag, secret, ["10.99.0.1/24"])
    )
    try:
        # This overlaps the old pool of the same core, but not any other core.
        config = xray_wireguard(tag, secret, ["10.99.0.1/25"])
        response = client.put(
            f"/api/core/{core['id']}",
            headers=auth_headers(access_token),
            json={
                "name": core["name"],
                "type": "xray",
                "config": config,
                "exclude_inbound_tags": [],
                "fallbacks_inbound_tags": [],
            },
            params={"restart_nodes": False},
        )
        assert response.status_code == 200, response.text
        inbound = response.json()["config"]["inbounds"][0]
        assert inbound["settings"]["address"] == ["10.99.0.1/25"]
    finally:
        delete_core(access_token, core["id"])
