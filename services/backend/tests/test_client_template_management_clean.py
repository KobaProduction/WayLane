from unittest.mock import AsyncMock, Mock

import pytest

from app.client_template_management.application import (
    delete_selected,
    delete_template,
    update_template,
    validate_content,
)
from app.client_template_management.domain import TemplateRef, TemplateRejected, initial_flags

DEFAULT = TemplateRef(1, "fixture", "xray_subscription", True, False)
REPLACEMENT = TemplateRef(2, "replacement", "xray_subscription", False, False)


@pytest.fixture
def port():
    store = Mock()
    store.find = AsyncMock(return_value=DEFAULT)
    store.find_selected = AsyncMock(return_value=[DEFAULT])
    store.validate = AsyncMock()
    store.edit = AsyncMock(return_value=DEFAULT)
    store.count_kind = AsyncMock(return_value=2)
    store.replacement = AsyncMock(return_value=REPLACEMENT)
    store.make_default = AsyncMock()
    store.clear_host_refs = AsyncMock(return_value=1)
    store.remove = AsyncMock()
    store.remove_many = AsyncMock()
    store.synchronize = AsyncMock()
    return store


@pytest.mark.asyncio
async def test_single_default_replacement_follows_delete_while_batch_precedes_it(port):
    await delete_template(port, 1)
    assert [call[0] for call in port.mock_calls] == [
        "find", "count_kind", "replacement", "clear_host_refs", "remove", "make_default", "log", "synchronize",
    ]
    port.replacement.assert_awaited_once_with(DEFAULT.kind, {1}, single=True)
    port.reset_mock()
    assert await delete_selected(port, [1]) == ["fixture"]
    assert [call[0] for call in port.mock_calls] == [
        "find_selected", "count_kind", "replacement", "make_default", "clear_host_refs",
        "remove_many", "synchronize", "log", "log_cleared",
    ]
    port.replacement.assert_awaited_once_with(DEFAULT.kind, {1}, single=False)


@pytest.mark.asyncio
async def test_missing_selection_and_last_type_are_rejected_before_mutating(port):
    with pytest.raises(TemplateRejected) as exc:
        await delete_selected(port, [1, 2])
    assert exc.value.status == 404
    port.count_kind.assert_not_awaited()
    port.count_kind.return_value = 1
    with pytest.raises(TemplateRejected) as exc:
        await delete_selected(port, [1])
    assert exc.value.status == 403
    port.remove_many.assert_not_awaited()
    port.clear_host_refs.assert_not_awaited()
    port.synchronize.assert_not_awaited()


@pytest.mark.asyncio
async def test_default_cannot_be_unset_and_content_validation_precedes_guard(port):
    with pytest.raises(TemplateRejected) as exc:
        await update_template(port, 1, "fixture", False)
    assert exc.value.status == 400
    assert [call[0] for call in port.mock_calls] == ["find", "validate"]


def test_validation_keeps_existing_codec_and_nonempty_array_requirements():
    codec = Mock()
    codec.decode.return_value = {"list": [1]}
    validate_content(codec, "user_agent", "fixture")
    codec.decode.return_value = {"inbounds": [{}], "outbounds": []}
    with pytest.raises(TemplateRejected, match="at least one outbound proxy"):
        validate_content(codec, "singbox_subscription", "fixture")
    codec.decode.return_value = "plain YAML fixture"
    validate_content(codec, "clash_subscription", "fixture")


def test_first_template_is_system_and_default_even_without_explicit_default():
    assert initial_flags(0, False) == (True, True)
    assert initial_flags(1, True) == (True, False)
    assert initial_flags(1, False) == (False, False)
