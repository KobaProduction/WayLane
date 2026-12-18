"""Exercise private composition ordering and placement without storage or crypto drivers."""

import asyncio
from unittest.mock import call, create_autospec

import pytest

from app.core_catalog_bindings.application import compile_protected_bindings
from app.core_catalog_bindings.domain import BindingConflict, BoundReference, ProtectedPart, ProtectedPlacement
from app.core_catalog_bindings.ports import ProtectedResolution

_ORIGINAL = [{"name": "unchanged", "future": {"enabled": True}}]
_FIELD = "/inbounds/unchanged/protocol/setting"
_TLS = "/inbounds/unchanged/tls_targets/target0/certificate"


def stored(block: str, mode: str, pointer: str | None, *, identity: str = "current", pinned: int | None = None) -> BoundReference:
    return {"block_id": block, "insertion_mode": mode, "target_pointer": pointer,
            "target_identity": identity, "pinned_revision": pinned}


def fake():
    store = create_autospec(ProtectedResolution, instance=True)
    store.target_identity.return_value = "current"
    store.supports_tls_pair.return_value = True
    store.exclusive_slot.return_value = False
    store.resolve.side_effect = lambda block, *_args, **_kwargs: ProtectedPart("fixture", f"sealed:{block}")
    store.merge_append.side_effect = lambda graph, parts: [*graph, {"appended": [part.material for part in parts]}]
    store.overlay.side_effect = lambda graph, placement: [*graph, {"path": placement.pointer, "value": placement.material}]
    return store


def test_private_compilation_keeps_source_resolution_order_but_applies_all_appends_before_overlays():
    async def exercise():
        ports = fake()
        result = await compile_protected_bindings(
            ports,
            _ORIGINAL,
            [
                stored("a-first", "replace", _FIELD, pinned=8),
                stored("b-second", "append", None),
                stored("c-third", "concat", _FIELD, pinned=12),
            ],
            extra=("fixture", "extra-private", "merge", _FIELD, "current"),
        )
        _verify_compilation_order(ports, result)

    asyncio.run(exercise())


def _verify_compilation_order(ports, result):
    assert ports.resolve.await_args_list == [
        call("a-first", 8, append=False, source=_ORIGINAL, pointer=_FIELD),
        call("b-second", None, append=True, source=_ORIGINAL, pointer=None),
        call("c-third", 12, append=False, source=_ORIGINAL, pointer=_FIELD),
    ]
    ports.merge_append.assert_called_once_with(_ORIGINAL, [ProtectedPart("fixture", "sealed:b-second")])
    assert [x.args[1] for x in ports.overlay.call_args_list] == [
        ProtectedPlacement(_FIELD, "replace", "sealed:a-first"),
        ProtectedPlacement(_FIELD, "concat", "sealed:c-third"),
        ProtectedPlacement(_FIELD, "merge", "extra-private"),
    ]
    assert result[0] == _ORIGINAL[0] and result[1] == {"appended": ["sealed:b-second"]}
    assert result[-1] == {"path": _FIELD, "value": "extra-private"}
    ports.verify_compilation.assert_called_once_with(result)
    assert ports.method_calls[-1] == call.verify_compilation(result)


def test_stale_bound_identity_rejects_before_resolving_and_the_draft_error_remains_distinct():
    async def exercise():
        protected = fake()
        with pytest.raises(BindingConflict, match="reattach the binding"):
            await compile_protected_bindings(protected, _ORIGINAL, [stored("hidden", "replace", _FIELD, identity="old")])
        protected.resolve.assert_not_awaited()
        protected.merge_append.assert_not_called()
        tentative = fake()
        with pytest.raises(BindingConflict, match="changed; reload"):
            await compile_protected_bindings(tentative, _ORIGINAL, [], extra=("fixture", "private", "merge", _FIELD, "old"))
        tentative.resolve.assert_not_awaited()
        tentative.overlay.assert_not_called()
        tentative.verify_compilation.assert_not_called()

    asyncio.run(exercise())


@pytest.mark.parametrize("kind,mode,compatible,expected_error", [
    ("tls-pair", "replace", True, "TLS pair must merge"),
    ("tls-pair", "merge", False, "TLS pair must merge"),
    ("ordinary-block", "merge", True, "Use a protected TLS pair"),
    ("tls-pair", "merge", True, None),
])
def test_certificate_placement_requires_a_supported_tls_pair_merge(kind, mode, compatible, expected_error):
    async def exercise():
        ports = fake()
        ports.resolve.side_effect = None
        ports.resolve.return_value = ProtectedPart(kind, "sealed certificate fixture")
        ports.supports_tls_pair.return_value = compatible
        pending = [stored("certificate", mode, _TLS, pinned=5)]
        if expected_error is not None:
            with pytest.raises(BindingConflict, match=expected_error):
                await compile_protected_bindings(ports, _ORIGINAL, pending)
            ports.overlay.assert_not_called()
            ports.verify_compilation.assert_not_called()
        else:
            assert (await compile_protected_bindings(ports, _ORIGINAL, pending))[-1]["path"] == _TLS
        if kind == "tls-pair" and mode == "merge":
            ports.supports_tls_pair.assert_called_once_with(_ORIGINAL, _TLS)
        else:
            ports.supports_tls_pair.assert_not_called()

    asyncio.run(exercise())
