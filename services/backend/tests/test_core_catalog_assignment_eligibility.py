"""The first visible assignment blocker wins before private/driver observations."""

from unittest.mock import Mock, call

import pytest

from app.core_catalog_records.domain import assignment_block_reason


@pytest.mark.parametrize(("error", "legacy", "modern", "profile_generation", "pilot", "status", "reason", "observations"), [
    ("profile_recovery_required", True, False, 8, False, "pending", "runtimeRecovery", []),
    ("profile_uncertain", True, False, 8, False, "pending", "uncertain", []),
    (None, True, False, 8, False, "pending", "legacyProfile", [call.legacy()]),
    (None, False, False, 8, False, "pending", "updateNode", [call.legacy(), call.modern()]),
    (None, False, True, 8, False, "pending", "staleNode", [call.legacy(), call.modern()]),
    (None, False, True, 9, False, "pending", "unsupportedRuntime", [call.legacy(), call.modern(), call.pilot()]),
    (None, False, True, 9, True, "pending", "applyRevisionQueued", [call.legacy(), call.modern(), call.pilot()]),
    (None, False, True, 9, True, "applied", None, [call.legacy(), call.modern(), call.pilot()]),
    (None, False, True, None, True, None, None, [call.legacy(), call.modern(), call.pilot()]),
])
def test_operator_visible_target_reason_priority(error, legacy, modern, profile_generation, pilot, status, reason, observations):
    adapter = Mock()
    adapter.legacy.return_value = legacy
    adapter.modern.return_value = modern
    adapter.pilot.return_value = pilot
    assert assignment_block_reason(
        last_error=error, generation=9, profile_generation=profile_generation, profile_status=status,
        has_legacy_profile=adapter.legacy, supports_native_editor=adapter.modern, supports_runtime=adapter.pilot,
    ) == reason
    assert adapter.mock_calls == observations
