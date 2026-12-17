"""Passkey removal admission and ownership precede mutation and commit."""

from unittest.mock import Mock, call, create_autospec

import pytest

from app.admin_access.application.passkeys import remove_passkey
from app.admin_access.domain.passkeys import PasskeyAccessDenied, PasskeyNotFound, PasskeyOwnerNotFound
from app.admin_access.ports import PasskeyRemoval


@pytest.mark.asyncio
async def test_authorized_owner_missing_preserves_not_found():
    store = create_autospec(PasskeyRemoval, instance=True)
    store.admin_exists.return_value = False
    enforce_other = Mock()
    with pytest.raises(PasskeyOwnerNotFound):
        await remove_passkey(store, actor_id=1, target_id=2, passkey_id=3, enforce_other=enforce_other)
    assert store.mock_calls == [call.admin_exists(2)]
    enforce_other.assert_called_once_with()


@pytest.mark.asyncio
async def test_cross_account_denial_precedes_lookup_and_delete():
    store = create_autospec(PasskeyRemoval, instance=True)
    enforce_other = Mock(side_effect=PasskeyAccessDenied)
    with pytest.raises(PasskeyAccessDenied):
        await remove_passkey(store, actor_id=1, target_id=2, passkey_id=3, enforce_other=enforce_other)
    assert store.mock_calls == []
    enforce_other.assert_called_once_with()


@pytest.mark.asyncio
async def test_no_self_owner_never_accesses_storage():
    store = create_autospec(PasskeyRemoval, instance=True)
    enforce_other = Mock()
    with pytest.raises(PasskeyNotFound):
        await remove_passkey(store, actor_id=None, passkey_id=3, enforce_other=enforce_other)
    assert store.mock_calls == []
    enforce_other.assert_not_called()


@pytest.mark.asyncio
async def test_wrong_owner_returns_missing_and_never_commits():
    store = create_autospec(PasskeyRemoval, instance=True)
    store.delete_owned.return_value = False
    enforce_other = Mock()
    with pytest.raises(PasskeyNotFound):
        await remove_passkey(store, actor_id=1, passkey_id=3, enforce_other=enforce_other)
    assert store.mock_calls == [call.delete_owned(1, 3), call.rollback()]
    enforce_other.assert_not_called()


@pytest.mark.asyncio
async def test_authorized_target_is_the_only_owner_used_for_delete():
    store = create_autospec(PasskeyRemoval, instance=True)
    store.admin_exists.return_value = True
    store.delete_owned.return_value = True
    enforce_other = Mock()
    await remove_passkey(store, actor_id=1, target_id=2, passkey_id=3, enforce_other=enforce_other)
    assert store.mock_calls == [call.admin_exists(2), call.delete_owned(2, 3), call.commit()]
    enforce_other.assert_called_once_with()
