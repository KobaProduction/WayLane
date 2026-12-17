"""Check credential safety and transactional scope without a node or image pull."""

import asyncio
from unittest.mock import call, create_autospec

import pytest

from app.node_oci_settings.application import RegistrySettings
from app.node_oci_settings.domain import Change, Credentials, InvalidRegistry, Registry, RegistryConflict
from app.node_oci_settings.ports import RegistryStore


def fixture():
    store = create_autospec(RegistryStore, instance=True)
    store.node.return_value = True
    store.active_repository.return_value = None
    store.preferred.return_value = "official"
    store.registries.return_value = []
    store.shared_username.return_value = None
    return store, RegistrySettings(store, "official", 16)


def test_current_credentials_never_loaded_or_revoked_while_registry_is_active():
    async def run():
        store, service = fixture()
        store.active_repository.return_value = "protected"
        change = Change("n", "protected", "new", "secret", False)
        with pytest.raises(RegistryConflict, match="Node update is active"):
            await service.save(change)
        with pytest.raises(RegistryConflict, match="active Node update"):
            await service.remove("n", "protected")
        store.credentials.assert_not_awaited()
        store.protect.assert_not_called()
        store.remove.assert_not_awaited()
        store.commit.assert_not_awaited()
    asyncio.run(run())


def test_node_password_is_opaque_and_same_username_can_retain_it():
    async def run():
        store, service = fixture()
        store.credentials.return_value = Credentials("operator", "ciphertext")
        store.registries.return_value = [Registry("official", "operator", True)]
        change = Change("n", "official", "operator", None, True)
        result = await service.save(change)
        assert store.mock_calls[:8] == [
            call.node("n", lock=True), call.active_repository("n"), call.credentials("n", "official"),
            call.save("n", "official", Credentials("operator", "ciphertext"), exists=True),
            call.select("n", "official"), call.commit(), call.node("n", lock=False), call.preferred("n"),
        ]
        assert result["registries"][0]["credential_scope"] == "node"
        assert "ciphertext" not in repr(result)
    asyncio.run(run())


def test_unpaired_changes_never_encrypt_or_write_credentials():
    async def run():
        store, service = fixture()
        store.credentials.return_value = Credentials("operator", "ciphertext")
        with pytest.raises(InvalidRegistry, match="replacement password"):
            await service.save(Change("n", "official", "different", None, False))
        with pytest.raises(InvalidRegistry, match="requires a username"):
            await service.save(Change("n", "official", "", "replacement", False))
        store.protect.assert_not_called()
        store.save.assert_not_awaited()
    asyncio.run(run())


def test_official_inherits_shared_scope_but_custom_entries_do_not():
    async def run():
        store, service = fixture()
        store.shared_username.return_value = "shared"
        store.registries.return_value = [Registry("elsewhere", "", False)]
        view = await service.listing("n")
        official, custom = view["registries"]
        assert official["credential_scope"] == "shared" and official["username"] == "shared"
        assert custom["credential_scope"] == "none" and custom["username"] == ""
        assert official["has_credentials"] and not custom["has_credentials"]
        store.credentials.assert_not_awaited()
    asyncio.run(run())
