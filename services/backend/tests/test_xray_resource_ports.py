"""Check Xray resource generation, ownership, and read model with local ports."""

import asyncio
from unittest.mock import call, create_autospec

import pytest

from app.xray_resources.application import XrayResources
from app.xray_resources.domain import Conflict, ResourceMissing, Snapshot
from app.xray_resources.ports import Documents, Resources


def fixture(limit=12):
    store = create_autospec(Resources, instance=True)
    documents = create_autospec(Documents, instance=True)
    store.approved.return_value = True
    store.queue.return_value = True
    store.wss.return_value = True
    store.current.return_value = Snapshot(5, "running", {"inbounds": []})
    store.inbound_registered.return_value = True
    store.inbound_tags.return_value = []
    documents.inbound.return_value = {"protocol": "vless", "settings": {"clients": []}}
    return store, documents, XrayResources(store, documents, limit, frozenset({"vless"}))


def test_enable_managed_binding_and_queue_share_one_transaction():
    async def run():
        store, _, service = fixture()
        assert await service.enable("node", "group", 5) == {
            "inbound_tag": "group", "generation": 6, "status": "pending",
        }
        assert store.mock_calls == [
            call.approved("node"), call.current("node"), call.wss("node"),
            call.inbound_registered("group"), call.inbound_tags("node"), call.add_inbound("node", "group"),
            call.queue("node", 6, None, expected_runtime_status="running"), call.commit(),
        ]

    asyncio.run(run())


def test_managed_ownership_denies_manual_user_edit_before_secret_read():
    async def run():
        store, documents, service = fixture()
        store.inbound_tags.return_value = ["group"]
        with pytest.raises(Conflict, match="automatic subscription"):
            await service.set_users("node", "group", 5, [{"id": "test"}])
        store.current.assert_not_awaited()
        documents.users.assert_not_called()
        store.queue.assert_not_awaited()
        store.commit.assert_not_awaited()

    asyncio.run(run())


@pytest.mark.parametrize("reason", ["bound", "stale", "registry_full", "existing_clients"])
def test_enable_preconditions_do_not_write(reason):
    async def run():
        store, documents, service = fixture(limit=1)
        if reason == "bound":
            store.inbound_tags.return_value = ["group"]
        if reason == "registry_full":
            store.inbound_tags.return_value = ["other"]
        if reason == "existing_clients":
            documents.inbound.return_value = {"protocol": "vless", "settings": {"clients": [{"id": "test"}]}}
        with pytest.raises(Conflict):
            await service.enable("node", "group", 4 if reason == "stale" else 5)
        store.add_inbound.assert_not_awaited()
        store.queue.assert_not_awaited()
        store.commit.assert_not_awaited()

    asyncio.run(run())


def test_missing_managed_binding_does_not_queue():
    async def run():
        store, _, service = fixture()
        store.remove_inbound.return_value = False
        with pytest.raises(ResourceMissing, match="binding not found"):
            await service.disable("node", "group", 5)
        store.queue.assert_not_awaited()
        store.commit.assert_not_awaited()

    asyncio.run(run())


def test_inbound_identity_projection_never_returns_credentials():
    async def run():
        store, _, service = fixture()
        store.current.return_value = Snapshot(1, "running", {
            "inbounds": [{"tag": "group", "protocol": "socks", "port": 1080,
                          "settings": {"accounts": [{"user": "tester", "pass": "do-not-return"}]}}],
        })
        result = await service.inbounds("node")
        assert result == {"inbounds": [{"tag": "group", "protocol": "socks", "port": 1080,
                                        "security": None, "user_count": 1, "identities": ["tester"]}]}
        assert "do-not-return" not in repr(result)
        store.queue.assert_not_awaited()
        store.commit.assert_not_awaited()

    asyncio.run(run())
