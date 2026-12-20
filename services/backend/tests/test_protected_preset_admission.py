"""Protected preset decisions precede any resolution and never receive TLS material."""

import asyncio
from unittest.mock import AsyncMock, Mock

import pytest

from app.core_catalog_bindings.domain import BindingConflict
from app.core_configs_catalog.adapters import preset_bindings as adapter

_SOURCE = [{"name": "wg-test"}]
_POINTER = "/inbounds/wg-test/client_private_key"


def resolution(monkeypatch, block, material=None, *, valid_slot=False):
    locked = AsyncMock(return_value=block)
    resolve = AsyncMock(return_value=material)
    slot = Mock(return_value=valid_slot)
    crypto = Mock()
    monkeypatch.setattr(adapter.blocks, "read_block", locked)
    monkeypatch.setattr(adapter.presets, "resolve_for_node", resolve)
    monkeypatch.setattr(adapter, "_wireguard_slot", slot)
    monkeypatch.setattr(adapter, "validate_certificate_pair", crypto)
    return locked, resolve, slot, crypto


@pytest.mark.parametrize(("block", "pin", "append", "source", "error", "match", "inspect_slot"), [
    (None, 5, True, _SOURCE, BindingConflict, "no longer exists", False),
    ({"revision": 4}, 5, True, _SOURCE, BindingConflict, "Preset block changed", False),
    ({"revision": 5, "engine": "xray", "kind": "native.listener"}, 5, False, _SOURCE, ValueError, "incompatible", False),
    ({"revision": 5, "engine": "blazecore", "kind": "tls-pair"}, 5, True, _SOURCE, ValueError, "incompatible", False),
    ({"revision": 5, "engine": "wg", "kind": "native.listener"}, 5, True, _SOURCE, ValueError, "incompatible", False),
    ({"revision": 5, "engine": "wg", "kind": "wireguard-key"}, 5, False, None, ValueError, "incompatible", False),
    ({"revision": 5, "engine": "wg", "kind": "wireguard-key"}, 5, False, _SOURCE, ValueError, "incompatible", True),
])
def test_missing_stale_or_incompatible_presets_never_resolve(monkeypatch, block, pin, append, source, error, match, inspect_slot):
    locked, resolve, slot, crypto = resolution(monkeypatch, block)
    db = object()
    with pytest.raises(error, match=match):
        asyncio.run(adapter._expand(db, "opaque", pin, append=append, source=source, pointer=_POINTER))
    locked.assert_awaited_once_with(db, "opaque", lock=True)
    resolve.assert_not_awaited()
    crypto.assert_not_called()
    if inspect_slot:
        slot.assert_called_once_with(_SOURCE, _POINTER)
    else:
        slot.assert_not_called()


@pytest.mark.parametrize(("engine", "kind", "append", "lookup_engine"), [
    ("any", "native.listener", True, "blazecore"),
    ("blazecore", "arbitrary-field", False, "blazecore"),
    ("wg", "private-key", False, "wg"),
])
def test_allowed_presets_resolve_the_exact_locked_revision_and_engine(monkeypatch, engine, kind, append, lookup_engine):
    block = {"revision": 8, "kind": kind, "engine": engine}
    material = object()
    locked, resolve, slot, crypto = resolution(monkeypatch, block, material, valid_slot=True)
    db = object()
    result = asyncio.run(adapter._expand(db, "opaque", None, append=append, source=_SOURCE, pointer=_POINTER))
    assert result == (kind, material, block)
    locked.assert_awaited_once_with(db, "opaque", lock=True)
    resolve.assert_awaited_once_with(db, "%preset:block:opaque@8%", lookup_engine, lock=False)
    crypto.assert_not_called()
    if engine == "wg":
        slot.assert_called_once_with(_SOURCE, _POINTER)
    else:
        slot.assert_not_called()


@pytest.mark.parametrize("material", [
    "private-canary",
    {"cert": "public-placeholder"},
    {"cert": "public-placeholder", "key": "private-canary", "extra": False},
    {"cert": "public-placeholder", "key": 99},
    {"cert": {}, "key": "private-canary"},
])
def test_tls_shape_rejects_before_crypto_and_does_not_echo_values(monkeypatch, material):
    block = {"revision": 4, "kind": "tls-pair", "engine": "blazecore"}
    _, resolve, _, crypto = resolution(monkeypatch, block, material)
    with pytest.raises(ValueError, match="Protected TLS pair must contain certificate and private key") as error:
        asyncio.run(adapter._expand(object(), "opaque", 4, append=False))
    assert "private-canary" not in str(error.value)
    resolve.assert_awaited_once()
    crypto.assert_not_called()


def test_tls_strings_reach_only_private_crypto_boundary_and_crypto_failure_remains_generic(monkeypatch):
    block = {"revision": 4, "kind": "tls-pair", "engine": "blazecore"}
    material = {"cert": "public-placeholder", "key": "private-canary"}
    _, resolve, _, crypto = resolution(monkeypatch, block, material)
    db = object()
    _, resolved, _ = asyncio.run(adapter._expand(db, "opaque", 4, append=False))
    resolve.assert_awaited_once_with(db, "%preset:block:opaque@4%", "blazecore", lock=True)
    assert resolved is material
    crypto.assert_called_once_with(material["cert"], material["key"])
    crypto.side_effect = adapter.TlsPresetError("internal detail")
    with pytest.raises(ValueError, match="^Protected TLS pair is invalid$"):
        asyncio.run(adapter._expand(object(), "opaque", 4, append=False))
