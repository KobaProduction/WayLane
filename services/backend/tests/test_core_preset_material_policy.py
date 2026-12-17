import pytest

from app.core_preset_management.domain import (
    CorePresetError,
    VlessMaterialShape,
    validate_preset_routing,
    validate_reality_material,
    validate_vless_pair,
)


def test_preset_routing_rejects_another_managed_reference_and_oversized_media():
    with pytest.raises(CorePresetError, match="another preset reference"):
        validate_preset_routing({"rules": [], "waylanePresetId": None})
    with pytest.raises(CorePresetError, match="exceeds the size limit"):
        validate_preset_routing({"rules": [], "padding": "x" * 100000})
    assert validate_preset_routing({"rules": []}) == {"rules": []}


def test_preset_vless_shape_requires_matching_mode_and_length_bound():
    decrypt = VlessMaterialShape(True, True, "native", 100)
    with pytest.raises(CorePresetError, match="traffic modes must match"):
        validate_vless_pair(decrypt, VlessMaterialShape(True, True, "other", 100))
    with pytest.raises(CorePresetError, match="exceed the limit"):
        validate_vless_pair(decrypt, VlessMaterialShape(True, True, "native", 8193))
    validate_vless_pair(decrypt, VlessMaterialShape(True, True, "native", 8192))


def test_preset_reality_public_validation_keeps_short_id_and_verify_rules():
    validate_reality_material("derived", "derived", [""], has_seed=False, has_verify=False)
    with pytest.raises(CorePresetError, match="hexadecimal short IDs"):
        validate_reality_material("derived", None, ["gg"], has_seed=False, has_verify=False)
    with pytest.raises(CorePresetError, match="verify requires matching seed"):
        validate_reality_material("derived", None, ["aa"], has_seed=False, has_verify=True)
