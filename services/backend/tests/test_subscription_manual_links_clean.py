from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.subscription.application.manual_links import authorize_manual_links, manual_links
from app.subscription.domain.browser_view import allows_browser_links, redact_import_urls, safe_browser_link


@pytest.mark.parametrize(("enabled", "visible", "requires_device", "has_device", "expected"), [
    (True, True, False, False, True),
    (True, True, True, True, True),
    (True, True, True, False, False),
    (False, True, False, True, False),
    (True, False, False, True, False),
])
def test_manual_links_require_both_visibility_flags_and_effective_device_policy(
    enabled, visible, requires_device, has_device, expected,
):
    assert allows_browser_links(
        allow_copy=enabled, show_configs=visible, requires_device=requires_device, has_device=has_device,
    ) is expected


@pytest.mark.asyncio
async def test_manual_links_only_render_after_admission():
    events = []

    async def admit():
        events.append("admitted")

    async def render():
        events.append("rendered")
        return "line1\nline2", "text/plain"

    allowed = await authorize_manual_links(AsyncMock(return_value=True), admit)
    assert await manual_links(allowed, render) == ["line1", "line2"]
    assert events == ["admitted", "rendered"]


@pytest.mark.asyncio
async def test_hidden_or_denied_browser_never_uses_renderer_or_import_urls():
    admit = AsyncMock(side_effect=PermissionError)
    render = AsyncMock()
    allowed = await authorize_manual_links(AsyncMock(return_value=False), admit)
    assert await manual_links(allowed, render) == []
    admit.assert_not_awaited()
    render.assert_not_awaited()
    with pytest.raises(PermissionError):
        await authorize_manual_links(AsyncMock(return_value=True), admit)
    render.assert_not_awaited()
    app = SimpleNamespace(import_url="configured-value", name="Client")
    redact_import_urls([app], reveal=False)
    assert (app.import_url, app.name) == ("", "Client")


@pytest.mark.parametrize(("configured", "expected"), [
    (None, ""),
    ("malformed setting", ""),
    ("https://example.invalid/path", "https://example.invalid/path"),
    ("https://example.invalid/path with spaces", ""),
])
def test_browser_link_projection_is_non_destructive_and_rejects_malformed_values(configured, expected):
    assert safe_browser_link(configured) == expected
