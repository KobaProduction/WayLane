"""Historical capability handling does not grant active control."""

import pytest

from app.node_enrollment.domain import active_capabilities
from app.node_event_history.domain import validate_event


def test_retired_awg_capabilities_are_filtered_without_losing_active_negotiation():
    supported = ["xray.protobuf.binary", "blazecore.protobuf.binary"]
    assert active_capabilities([supported[0], "awg.protobuf.binary", "awg.peer.endpoint.v1", supported[1]]) == supported


def test_retired_core_cannot_append_new_runtime_events():
    with pytest.raises(ValueError):
        validate_event("awg_result", "running", "awg/default", 1)
    validate_event("xray_result", "running", "xray/default", 1)
    validate_event("blazecore_result", "running", "blazecore/default", 1)
