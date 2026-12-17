import base64
from unittest.mock import AsyncMock

import pytest

from app.subscription.application.native_delivery import deliver_native


@pytest.fixture
def port():
    source = AsyncMock()
    source.render.return_value = (base64.b64encode(b"fixture config").decode(), "text/plain")
    source.headers.return_value = ({"Cache-Control": "no-store"}, ["#Stub: marker"])
    return source


@pytest.mark.asyncio
async def test_native_delivery_orders_admission_accounting_render_and_placement(port):
    result = await deliver_native(port, placement=lambda: ("body_start", True))
    assert [call[0] for call in port.mock_calls] == ["admit", "record", "render", "headers"]
    assert base64.b64decode(result.body) == b"#Stub: marker\nfixture config"
    assert result.headers == {"Cache-Control": "no-store"}
    assert result.media_type == "text/plain"


@pytest.mark.asyncio
@pytest.mark.parametrize(("stage", "previous"), [
    ("admit", []), ("record", ["admit"]), ("render", ["admit", "record"]),
    ("headers", ["admit", "record", "render"]),
])
async def test_failed_native_stage_does_not_run_later_effects(port, stage, previous):
    getattr(port, stage).side_effect = RuntimeError("local fixture rejected")
    with pytest.raises(RuntimeError, match="local fixture rejected"):
        await deliver_native(port, placement=lambda: ("body_start", True))
    assert [call[0] for call in port.mock_calls] == [*previous, stage]


@pytest.mark.asyncio
async def test_native_zip_bytes_are_not_rewritten_by_body_placement(port):
    port.render.return_value = (b"archive bytes", "application/zip")
    result = await deliver_native(port, placement=lambda: ("body_end", False))
    assert result.body == b"archive bytes"
