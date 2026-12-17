"""Check Xray resource generation, ownership, and read model with local ports."""

import asyncio
from unittest.mock import call, create_autospec

import pytest

from app.xray_resources.application import XrayCertificates, XrayResources
from app.xray_resources.domain import Conflict, ResourceMissing, Snapshot, TargetNode, TLSBinding
from app.xray_resources.ports import CertificateBindings, Documents, Resources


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
            call.begin(), call.approved("node"), call.current("node"), call.wss("node"),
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
        store.begin.assert_not_awaited()

    asyncio.run(run())


def test_tls_registry_bounds_and_projection_are_fail_closed():
    async def run():
        store, _, _ = fixture()
        bindings = create_autospec(CertificateBindings, instance=True)
        service = XrayCertificates(store, bindings, 1, 1)
        bindings.targets.return_value = (2, [])
        with pytest.raises(Conflict, match="certificate registry"):
            await service.targets()
        bindings.targets.assert_awaited_once_with(2)
        bindings.binding_views.assert_not_awaited()

        bindings.targets.return_value = (1, [TargetNode("n", "name", 4, 5, "running", {"inbounds": [
            {"tag": "tls", "streamSettings": {"security": "tls", "private_key": "do-not-return"}},
            {"tag": "local", "streamSettings": {"security": "none"}},
        ]})])
        bindings.binding_views.return_value = []
        assert await service.targets() == {"targets": [
            {"node_uuid": "n", "node_name": "name", "inbound_tag": "tls", "core_id": 4,
             "generation": 5, "runtime_status": "running"},
        ], "bindings": []}
        store.begin.assert_not_awaited()

    asyncio.run(run())


@pytest.mark.parametrize("operation", ["bind", "unbind"])
def test_tls_binding_does_not_commit_or_ack_when_its_refresh_loses_the_generation(operation):
    async def run():
        store, _, _ = fixture()
        bindings = create_autospec(CertificateBindings, instance=True)
        service = XrayCertificates(store, bindings, 1, 2)
        bindings.has_preset.return_value = True
        bindings.has_tls_inbound.return_value = True
        bindings.remove.return_value = True
        bindings.refresh.return_value = False
        with pytest.raises(Conflict, match="stale"):
            if operation == "bind":
                await service.bind(TLSBinding("node", "group", 5, "preset"))
            else:
                await service.unbind("node", "group", 5)
        if operation == "bind":
            bindings.bind.assert_awaited_once_with("node", "group", "preset")
        else:
            bindings.remove.assert_awaited_once_with("node", "group")
        bindings.refresh.assert_awaited_once_with("node", expected_generation=5)
        store.rollback.assert_awaited_once()
        store.commit.assert_not_awaited()

    asyncio.run(run())


def test_tls_batch_refresh_only_commits_after_each_bounded_target():
    async def run():
        store, _, _ = fixture()
        bindings = create_autospec(CertificateBindings, instance=True)
        service = XrayCertificates(store, bindings, 1, 2)
        bindings.has_preset.return_value = True
        bindings.approved_nodes.return_value = ["one", "two"]
        bindings.refresh.side_effect = [False, True]
        assert await service.apply("selected") == {"nodes": [
            {"node_uuid": "one", "status": "skipped"}, {"node_uuid": "two", "status": "pending"},
        ]}
        assert bindings.mock_calls == [
            call.has_preset("selected"), call.approved_nodes("selected", 3), call.refresh("one"), call.refresh("two"),
        ]
        assert store.mock_calls == [call.begin(), call.commit()]

    asyncio.run(run())
