"""Native block compatibility manifest originates in the Backend owner domain."""

import asyncio

from app.core_configs_catalog.domain.preset_composition import NATIVE_BLOCK_KINDS
from app.routers.composable_presets import list_reusable_block_capabilities


def test_backend_preset_manifest_advertises_only_supported_native_shapes():
    manifest = asyncio.run(list_reusable_block_capabilities())
    choices = manifest["blazecore"]
    assert {item["kind"] for item in choices} == NATIVE_BLOCK_KINDS
    assert {item["shape"] for item in choices} == {"object", "array"}
    assert manifest["requires_manual_node_apply"] is True
    assert manifest["revision_model"] == "pinned-or-floating"
    assert manifest["blazecore_default_kind"] in NATIVE_BLOCK_KINDS
    assert all("private_key" not in str(choice) for choice in choices)
