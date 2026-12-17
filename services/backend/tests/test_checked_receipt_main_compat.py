"""Preserve current-main validated receipt shape through the detached clean apply core."""

from uuid import UUID

import pytest

from app.blazecore_apply.domain import parsed_receipt

OPERATION = str(UUID("3f4bb2a0-3d49-41e6-adfd-56c4a7659f64"))
EPOCH = "b9adb262-58bf-4f4a-af67-d075791410e9"
ALLOWED = frozenset({"profile_recovery_required"})

READY = {"operation_id": OPERATION, "mode": "swap", "epoch": EPOCH, "native_generation": "4",
         "sections": ["private", "routing"], "objects": [
             {"section": "private", "name": "not-published", "operation": "changed"},
             {"section": "routing", "name": "approved-tag", "operation": "changed"},
         ]}


@pytest.mark.parametrize("changes", [
    {"operation_id": OPERATION.upper()}, {"epoch": EPOCH.replace("-", "")}, {"disruptive": "yes"},
    {"native_generation": "18446744073709551616"}, {"error_code": "profile_recovery_required"},
    {"error_code": "untagged-error"}, {"sections": "routing"}, {"sections": ["routing"] * 33},
    {"sections": ["routing", 7]}, {"objects": ["corrupt"]},
    {"objects": [{"section": "unreported", "name": "x", "operation": "changed"}]},
    {"objects": [{"section": "routing", "name": "", "operation": "changed"}]},
    {"objects": [{"section": "routing", "name": "x", "operation": "invalid"}]},
])
def test_malformed_or_ambiguous_receipt_is_not_an_authoritative_outcome(changes):
    with pytest.raises(ValueError):
        parsed_receipt({**READY, **changes}, ALLOWED)


def test_matching_receipt_preserves_public_inventory_without_private_objects():
    assert parsed_receipt(READY, ALLOWED) == (OPERATION, "ready", {
        "mode": "swap", "epoch": EPOCH, "native_generation": "4", "disruptive": True,
        "sections": ["routing"], "objects": [{"section": "routing", "name": "approved-tag", "operation": "changed"}],
    })


def test_allowlisted_error_is_an_error_not_an_inferred_success():
    receipt = {"operation_id": OPERATION, "error_code": "profile_recovery_required"}
    assert parsed_receipt(receipt, ALLOWED) == (OPERATION, "error", {"error_code": "profile_recovery_required"})
