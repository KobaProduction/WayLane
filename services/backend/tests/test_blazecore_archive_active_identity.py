"""An active archive is not an OCI image or merely a queued request."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest

from app.blazecore_control.domain import desired_view
from app.blazecore_control.domain.archive import (
    ARCHIVE_ASSET,
    ARCHIVE_CAPABILITY,
    ARCHIVE_LAUNCHER,
    ARCHIVE_PROVIDER,
    decode_archive_config,
    encode_archive_config,
)
from app.blazecore_control.domain.release import valid_blaze_image, valid_managed_config
from app.blazecore_grants.adapters import _valid_endpoint_runtime
from app.blazecore_grants.domain import MAX_GRANTS, GrantCandidate, checked_grant_projection
from app.node_core_results.domain import CoreResult, Current, reconcile

DIGEST = "sha256:" + "6" * 64
BINARY = "sha256:" + "7" * 64
ARTIFACT = {
    "provider": ARCHIVE_PROVIDER, "release_id": "gh:17", "tag": "v0.33", "version": "0.33",
    "source_sha": "a" * 40, "asset_id": 25, "asset_name": ARCHIVE_ASSET, "asset_size": 2151,
    "archive_digest": DIGEST, "launcher_image": ARCHIVE_LAUNCHER,
}


def test_archive_receipt_readback_and_capability_are_separate_from_oci():
    config = encode_archive_config(ARTIFACT, BINARY)
    assert valid_managed_config(None, config)
    assert not valid_blaze_image(ARCHIVE_LAUNCHER)
    assert decode_archive_config(config).executable_digest == BINARY
    stored = {"generation": 4, "applied_generation": 4, "runtime_status": "running", "action": "deploy",
              "image": None, "config": config, "reported_at": datetime.now(UTC), "last_error": None}
    active = desired_view(stored)
    assert active["execution_provider"] == ARCHIVE_PROVIDER
    assert active["archive_digest"] == DIGEST and active["reported_version"] == "0.33"
    assert active["image"] is None and "executable_digest" not in active
    for changes in ({"applied_generation": 3}, {"runtime_status": "pending"}, {"reported_at": None}):
        assert "execution_provider" not in desired_view({**stored, **changes})
    grant = {"runtime_image": None, "runtime_config": config, "capabilities": []}
    assert not _valid_endpoint_runtime(grant)
    assert _valid_endpoint_runtime({**grant, "capabilities": [ARCHIVE_CAPABILITY]})


def test_checked_grants_distinguish_zero_eligible_from_overflow_or_collision():
    now = datetime.now(UTC)
    credential = {"vless": {"id": str(uuid4())}}
    candidate = GrantCandidate(uuid4(), credential, None)
    other = GrantCandidate(uuid4(), credential, None)
    empty = checked_grant_projection([], now, None)
    assert empty.complete and empty.grants == []
    collision = checked_grant_projection([candidate, other], now, None)
    assert not collision.complete and collision.failure == "credential_collision" and collision.grants == []
    overflow = checked_grant_projection([candidate] * (MAX_GRANTS + 1), now, None)
    assert not overflow.complete and overflow.failure == "capacity" and overflow.grants == []


def test_legacy_core_results_cannot_change_active_archive_state():
    result = CoreResult("test-node", "blazecore", "blazecore/default", 4, "running", "")
    archive = Current(4, 4, "deploy", "running", separate_archive_result_required=True)
    assert reconcile(result, archive) is None
    ordinary = Current(4, 3, "deploy", "pending")
    assert reconcile(result, ordinary).generation == 4


@pytest.mark.parametrize(("field", "value"), [
    ("provider", "oci"), ("launcher_image", "gcr.io/distroless/cc-debian13:nonroot"),
    ("tag", "latest"), ("asset_name", "../blazecore"), ("asset_id", True),
    ("asset_size", 32 * 1024 * 1024 + 1), ("archive_digest", "sha256:" + "A" * 64),
])
def test_archive_active_identity_rejects_descriptor_or_namespace_drift(field, value):
    with pytest.raises(ValueError):
        encode_archive_config({**ARTIFACT, field: value}, BINARY)
    shaped = encode_archive_config(ARTIFACT, BINARY)
    shaped["release"][field] = value
    assert decode_archive_config(shaped) is None
