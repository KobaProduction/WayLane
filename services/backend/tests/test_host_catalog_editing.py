from unittest.mock import Mock, call

import pytest

from app.host_catalog.application import HostEditing
from app.host_catalog.domain import (
    DownloadHostMissing,
    HostChange,
    HostDraft,
    HostEditRejected,
    HostEntry,
    HostTemplateMissing,
)
from app.host_catalog.ports import HostEditingStore, HostWriteEffects

SYNTHETIC_PERSISTENCE = object()


@pytest.mark.asyncio
async def test_host_creation_validates_template_download_and_inbound_before_save():
    store = Mock(spec=HostEditingStore)
    store.xray_template_eligibility.return_value = True
    store.lookup_reference.return_value = HostEntry(2, "download", None)

    draft = HostDraft(None, "inbound", 5, 2, SYNTHETIC_PERSISTENCE)
    await HostEditing(store, Mock(spec=HostWriteEffects)).create(draft)

    assert store.mock_calls == [
        call.xray_template_eligibility(5),
        call.lookup_reference(2),
        call.validate_inbounds(["inbound"]),
        call.create(draft),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(("eligibility", "error"), [(None, HostTemplateMissing), (False, HostEditRejected)])
async def test_host_invalid_template_is_rejected_before_resource_lookup_or_write(eligibility, error):
    store = Mock(spec=HostEditingStore)
    effects = Mock(spec=HostWriteEffects)
    store.xray_template_eligibility.return_value = eligibility

    with pytest.raises(error):
        await HostEditing(store, effects).create(HostDraft(None, "inbound", 5, 2, SYNTHETIC_PERSISTENCE))

    assert store.mock_calls == [call.xray_template_eligibility(5)]
    assert effects.mock_calls == []


@pytest.mark.asyncio
async def test_single_host_rejects_self_and_unknown_download_before_mutation():
    store = Mock(spec=HostEditingStore)
    editor = HostEditing(store, Mock(spec=HostWriteEffects))

    with pytest.raises(HostEditRejected, match="same as the host"):
        await editor.modify(2, HostDraft(100, "inbound", None, 2, SYNTHETIC_PERSISTENCE))
    assert store.mock_calls == []

    store.lookup_reference.return_value = None
    with pytest.raises(DownloadHostMissing, match="download host not found"):
        await editor.modify(2, HostDraft(100, "inbound", None, 3, SYNTHETIC_PERSISTENCE))
    assert store.mock_calls == [call.lookup_reference(3)]


@pytest.mark.asyncio
async def test_host_batch_uses_proposed_values_and_protects_unchanged_parent():
    store = Mock(spec=HostEditingStore)
    store.prepare_batch.return_value = {1, 2, 3}
    store.batch_reference.return_value = HostEntry(3, "new child", None)
    store.batch_survivors.return_value = [HostEntry(1, "unchanged parent", 2), HostEntry(3, "new child", None)]
    draft = HostDraft(2, "inbound", None, 3, SYNTHETIC_PERSISTENCE)

    with pytest.raises(HostEditRejected, match="cannot have a download host"):
        await HostEditing(store, Mock(spec=HostWriteEffects)).modify_batch([draft])

    assert store.mock_calls == [call.prepare_batch(), call.batch_reference(3), call.batch_survivors({2}), call.rollback()]


@pytest.mark.asyncio
async def test_host_batch_accepts_fixing_parent_and_child_in_same_write():
    store = Mock(spec=HostEditingStore)
    store.prepare_batch.return_value = {1, 2, 3}
    store.batch_reference.return_value = HostEntry(3, "new child", None)
    store.batch_survivors.return_value = [HostEntry(3, "new child", None)]
    drafts = [HostDraft(1, "inbound", None, None, SYNTHETIC_PERSISTENCE), HostDraft(2, "inbound", None, 3, SYNTHETIC_PERSISTENCE)]

    await HostEditing(store, Mock(spec=HostWriteEffects)).modify_batch(drafts)

    assert store.mock_calls == [
        call.prepare_batch(),
        call.batch_reference(3),
        call.batch_survivors({1, 2}),
        call.validate_inbounds(["inbound"]),
        call.save_batch(drafts),
    ]


@pytest.mark.asyncio
async def test_host_batch_duplicates_rejected_before_validating_references():
    store = Mock(spec=HostEditingStore)
    store.prepare_batch.return_value = {2}
    draft = HostDraft(2, "inbound", None, 3, SYNTHETIC_PERSISTENCE)

    with pytest.raises(HostEditRejected, match="Duplicate host IDs"):
        await HostEditing(store, Mock(spec=HostWriteEffects)).modify_batch([draft, draft])

    assert store.mock_calls == [call.prepare_batch(), call.rollback()]


@pytest.mark.asyncio
async def test_host_single_announce_and_cache_follow_durable_write():
    trace = Mock()
    store = Mock(spec=HostEditingStore)
    effects = Mock(spec=HostWriteEffects)
    trace.attach_mock(store, "store")
    trace.attach_mock(effects, "effects")
    store.create.return_value = 5

    draft = HostDraft(None, "inbound", None, None, SYNTHETIC_PERSISTENCE)
    assert await HostEditing(store, effects).create(draft) == 5
    assert trace.mock_calls == [
        call.store.validate_inbounds(["inbound"]),
        call.store.create(draft),
        call.effects.announce(HostChange.CREATED, [5]),
        call.effects.refresh_cache(HostChange.CREATED, [5]),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime_failure", [True, False])
async def test_host_batch_rolls_back_storage_failure_but_not_post_commit_cache_failure(runtime_failure):
    store = Mock(spec=HostEditingStore)
    effects = Mock(spec=HostWriteEffects)
    store.prepare_batch.return_value = set()
    store.batch_survivors.return_value = []

    if runtime_failure:
        effects.refresh_cache.side_effect = RuntimeError("cache unavailable")
    else:
        store.save_batch.side_effect = RuntimeError("store unavailable")

    with pytest.raises(RuntimeError, match="unavailable"):
        await HostEditing(store, effects).modify_batch([HostDraft(None, "inbound", None, None, SYNTHETIC_PERSISTENCE)])

    if runtime_failure:
        store.rollback.assert_not_awaited()
        effects.refresh_cache.assert_awaited_once_with(HostChange.BATCH_MODIFIED, [])
    else:
        store.rollback.assert_awaited_once()
        effects.refresh_cache.assert_not_awaited()
    effects.announce.assert_not_called()
