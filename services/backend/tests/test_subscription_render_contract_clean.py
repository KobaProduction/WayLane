from unittest.mock import AsyncMock

import pytest

from app.subscription.application.render_config import render_config
from app.subscription.domain.render_formats import render_extension, render_format, render_is_base64


@pytest.mark.asyncio
@pytest.mark.parametrize(("target", "driver", "media", "extension", "encoded", "comments"), [
    ("clash_meta", "clash_meta", "text/yaml", ".yaml", False, True),
    ("clash", "clash", "text/yaml", ".yaml", False, True),
    ("sing_box", "sing_box", "application/json", ".json", False, False),
    ("links_base64", "links", "text/plain", ".txt", True, True),
    ("links", "links", "text/plain", ".txt", False, True),
    ("outline", "outline", "application/json", ".json", False, False),
    ("wireguard", "wireguard", "application/zip", ".zip", False, False),
    ("xray", "xray", "application/json", ".json", False, False),
])
async def test_public_render_format_controls_renderer_and_response_metadata(
    target, driver, media, extension, encoded, comments,
):
    port = AsyncMock()
    port.randomize.return_value = True
    payload = b"archive contents" if target == "wireguard" else "rendered text"
    port.render.return_value = payload
    user = object()
    assert await render_config(port, user, target) == (payload, media)
    port.render.assert_awaited_once_with(user, format_name=driver, as_base64=encoded, randomize=True)
    spec = render_format(target)
    assert spec is not None and spec.headers_in_body == comments
    assert render_extension(target) == extension
    assert render_is_base64(target) == encoded


def test_block_rule_does_not_create_new_render_target():
    assert render_format("block") is None
    assert render_extension("block") == ""
    assert not render_is_base64("block")
