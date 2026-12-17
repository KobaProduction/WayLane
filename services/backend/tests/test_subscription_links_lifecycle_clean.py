from unittest.mock import AsyncMock, Mock
from uuid import UUID

import pytest

from app.subscription.application.link_edits import rotate_link, update_links
from app.subscription.application.single_lifecycle import reissue_account, remove_account
from app.subscription.domain.link_edits import InvalidRetainedLink, LinkEdit, LinkRotated, LinkVersion

OLD = UUID(int=1)
NEW = UUID(int=2)


@pytest.fixture
def port():
    store = Mock()
    store.lock = AsyncMock()
    store.version.return_value = LinkVersion(2, OLD)
    store.update_alias = AsyncMock()
    store.persist_settings = AsyncMock()
    store.commit_rotation = AsyncMock()
    store.issue = AsyncMock()
    return store


@pytest.mark.asyncio
@pytest.mark.parametrize(("draft", "error"), [
    (LinkEdit(LinkVersion(1, NEW), False, False), LinkRotated),
    (LinkEdit(LinkVersion(2, OLD), True, False), InvalidRetainedLink),
    (LinkEdit(LinkVersion(2, NEW), True, True), InvalidRetainedLink),
])
async def test_invalid_link_change_has_no_alias_or_persistence_effect(port, draft, error):
    with pytest.raises(error):
        await update_links(port, draft)
    assert [call[0] for call in port.mock_calls] == ["lock", "version"]


@pytest.mark.asyncio
async def test_retain_previous_happens_before_identity_rotation(port):
    draft = LinkEdit(LinkVersion(2, NEW), True, False)
    assert await update_links(port, draft) is port.persist_settings.return_value
    assert [call[0] for call in port.mock_calls] == [
        "lock", "version", "update_alias", "change_public_uuid", "persist_settings",
    ]
    port.update_alias.assert_awaited_once_with(retain_previous=True)
    port.change_public_uuid.assert_called_once_with(NEW)


@pytest.mark.asyncio
async def test_alias_only_edit_keeps_current_public_generation(port):
    await update_links(port, LinkEdit(LinkVersion(2, OLD), False, True))
    port.change_public_uuid.assert_not_called()


@pytest.mark.asyncio
async def test_explicit_rotate_clears_alias_commits_and_only_then_issues_link(port):
    assert await rotate_link(port) is port.issue.return_value
    assert [call[0] for call in port.mock_calls] == [
        "lock", "clear_alias_and_advance", "commit_rotation", "issue",
    ]


@pytest.mark.asyncio
async def test_single_delete_snapshots_before_commit_and_withdraws_before_notification():
    lifecycle = Mock()
    lifecycle.before_delete = AsyncMock(return_value="view without signed URL")
    lifecycle.delete = AsyncMock()
    lifecycle.withdraw = AsyncMock()
    await remove_account(lifecycle)
    assert [call[0] for call in lifecycle.mock_calls] == ["before_delete", "delete", "withdraw", "notify_removed"]
    lifecycle.withdraw.assert_awaited_once_with("view without signed URL")


@pytest.mark.asyncio
async def test_single_reissue_stops_before_sync_if_credential_commit_fails():
    lifecycle = Mock()
    lifecycle.prepare_rotation = AsyncMock()
    lifecycle.rotate = AsyncMock(side_effect=RuntimeError("aborted"))
    lifecycle.reconcile = AsyncMock()
    with pytest.raises(RuntimeError, match="aborted"):
        await reissue_account(lifecycle)
    assert [call[0] for call in lifecycle.mock_calls] == ["prepare_rotation", "rotate"]
