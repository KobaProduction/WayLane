from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from app.subscription.application.group_selection import GroupSelectionHidden, select_subscription_groups
from app.subscription.application.preview_response import (
    PreviewContext,
    PreviewInput,
    plan_preview,
    select_preview_settings,
)
from app.subscription.domain.delivery_policy import choose_delivery, plan_refusal


def test_delivery_selects_first_rule_without_losing_diagnostic_matches():
    first = SimpleNamespace(target=SimpleNamespace(value="links"), blocked=False, matches=lambda _: True)
    second = SimpleNamespace(target=SimpleNamespace(value="block"), blocked=True, matches=lambda _: True)
    selected = choose_delivery([first, second], [], agent="Client", accept="*/*", browser_disabled=False)
    assert selected.client is first and selected.matches == [0, 1]
    assert selected.rejection is None


def test_notice_plan_preserves_happ_output_and_filters_migration_header():
    rule = SimpleNamespace(
        mode="notice_200", status=None,
        response_headers={"New-URL": "local-placeholder", "sub-info-X": "omit", "X-Preview": "keep"},
    )
    plan = plan_refusal(
        rule, reason="device_limit", happ=True, accept="application/yaml",
        format_name="clash", use_default=False, status=403,
    )
    assert (plan.kind, plan.status, plan.wire, plan.headers) == ("inert", 200, "links_base64", {"X-Preview": "keep"})
    denied = plan_refusal(
        rule, reason="device_limit", happ=False, accept="application/yaml",
        format_name="links_base64", use_default=False, status=403,
    )
    assert denied.kind == "unhandled"


@pytest.mark.asyncio
async def test_group_scope_rejects_before_any_query_and_grandfathers_only_given_groups():
    allowed = Mock(return_value=[1])
    io = AsyncMock(return_value=[SimpleNamespace(id=1), SimpleNamespace(id=3)])
    with pytest.raises(GroupSelectionHidden):
        await select_subscription_groups([3, 1, 3], allowed=allowed, existing=[], load=io)
    io.assert_not_awaited()
    rows = await select_subscription_groups([3, 1, 3], allowed=allowed, existing=[3], load=io)
    io.assert_awaited_once_with([3, 1])
    assert [row.id for row in rows] == [3, 1, 3]


@pytest.mark.asyncio
async def test_preview_prefers_draft_without_a_settings_read_or_override():
    persisted = AsyncMock(return_value="persisted")
    override = Mock(return_value="overridden")
    assert await select_preview_settings("draft", "policy", read=persisted, with_policy=override) == "draft"
    persisted.assert_not_awaited()
    override.assert_not_called()
    assert await select_preview_settings(None, "policy", read=persisted, with_policy=override) == "overridden"
    persisted.assert_awaited_once()
    override.assert_called_once_with("persisted", "policy")


@pytest.mark.parametrize(("browser", "expected"), [(False, {"providerid": "client"}), (True, {})])
def test_preview_only_reveals_provider_header_on_successful_native_projection(browser, expected):
    draft = PreviewInput(
        reason="allowed", webhook="local", device="missing", explicit_limit=None, device_count=0, user_agent="Client",
    )
    context = PreviewContext(
        commercial_enabled=False, delivery_rejection=None, browser=browser, allow_browser_config=True,
        show_config_links=True, response_headers={"ProviderID": "global"},
        client_headers={"providerid": " client ", "new-url": "must not appear"},
    )
    assert plan_preview(draft, context, None).success_headers == expected
