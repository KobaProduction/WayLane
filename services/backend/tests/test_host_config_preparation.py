from unittest.mock import Mock, call

import pytest

from app.host_catalog.application import HostConfigPreparation
from app.host_catalog.domain import HostConfigPreparationFailed, HostRenderCandidate, PreparedHostConfig
from app.host_catalog.ports import HostConfigSource


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", ["disabled", "unserved"])
async def test_unavailable_primary_host_does_not_resolve_or_render(reason):
    source = Mock(spec=HostConfigSource)
    host = HostRenderCandidate("other" if reason == "unserved" else "parent", reason == "disabled")

    assert await HostConfigPreparation(source).prepare(host, {"parent", "download"}) is None
    assert source.mock_calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("case", "candidate", "downstream", "omit"),
    [
        ("unconfigured", None, None, False),
        ("missing", None, None, True),
        ("retired_inbound", HostRenderCandidate("retired", False), None, True),
        ("disabled", HostRenderCandidate("download", True), None, True),
        ("invalid", HostRenderCandidate("download", False), None, True),
        ("ready", HostRenderCandidate("download", False), "downstream config", False),
    ],
)
async def test_explicit_download_does_not_fall_back_when_unusable(case, candidate, downstream, omit):
    source = Mock(spec=HostConfigSource)
    source.download_reference.return_value = None if case == "unconfigured" else 7
    source.lookup_download.return_value = candidate
    source.prepare_download.return_value = downstream
    source.prepare_host.return_value = "parent config"

    result = await HostConfigPreparation(source).prepare(HostRenderCandidate("parent", False), {"parent", "download"})
    assert result == PreparedHostConfig("parent config")

    expected = [call.download_reference()]
    if case != "unconfigured":
        expected.append(call.lookup_download(7))
    if case in {"missing", "retired_inbound"}:
        expected.append(call.warn_unavailable_download(7))
    if case in {"invalid", "ready"}:
        expected.append(call.prepare_download(7))
    expected.append(call.prepare_host(downstream, omit_download_settings=omit))
    assert source.mock_calls == expected


@pytest.mark.asyncio
async def test_unrenderable_primary_host_does_not_abort_preparation_batch():
    source = Mock(spec=HostConfigSource)
    source.download_reference.return_value = None
    source.prepare_host.side_effect = HostConfigPreparationFailed

    assert await HostConfigPreparation(source).prepare(HostRenderCandidate("parent", False), {"parent"}) is None
    source.prepare_host.assert_awaited_once_with(None, omit_download_settings=False)
