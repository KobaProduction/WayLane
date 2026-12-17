"""BlazeCore's report decisions without runtime access, billing writes or receipt exposure."""

from dataclasses import replace
from datetime import UTC, datetime

import pytest

from app.blazecore_usage.domain import Observation, decide_sample, observed_lease

NOW = datetime(2026, 12, 17, tzinfo=UTC)
LATER = str(int(NOW.timestamp()) + 30)
CURRENT = Observation("8", "native-sync", LATER)
BASELINE = {
    "uplink": "10", "downlink": "30", "billing_ready": True,
    "issued_revision": "8", "issued_profile_revision": 5, "issued_sync_id": "native-sync",
    "issued_expiry": LATER, "issued_credential_digest": "synthetic-digest",
    "lease_expires_at": LATER, "confirmed_profile_revision": 5, "confirmed_credential_digest": "synthetic-digest",
}


def decision(receipt=CURRENT, *, previous=BASELINE, up="12", down="34", billing=True, revision=5,
             credential="synthetic-digest"):
    return decide_sample(previous, receipt, NOW, up, down, billing_enabled=billing,
                         active_profile_revision=revision, admitted_credential_digest=credential)


def test_older_native_receipt_is_no_change_not_revocation_or_confirmation():
    old_receipt = replace(CURRENT, revision="7", applied_sync_id="older")
    assert observed_lease(BASELINE, old_receipt, NOW) == {}
    result = decision(old_receipt)
    assert result.lease == {} and result.eligible and result.charge == 6


@pytest.mark.parametrize("receipt", [
    replace(CURRENT, expires_at=None, revision="7"),
    replace(CURRENT, revision="9"),
    replace(CURRENT, applied_sync_id="wrong"),
    replace(CURRENT, expires_at=str(int(NOW.timestamp()))),
])
def test_revoked_conflicting_and_expired_receipts_clear_old_lease(receipt):
    result = decision(receipt)
    assert result.lease == {"lease_expires_at": None, "confirmed_profile_revision": None, "lease_observed_at": None,
                            "confirmed_credential_digest": None}
    assert not result.eligible and result.charge == 0


@pytest.mark.parametrize(("up", "down"), [("9", "35"), ("12", "29")])
def test_regressing_counters_ignore_sample_instead_of_resetting_baseline(up, down):
    assert decision(up=up, down=down) is None


def test_confirmed_lease_and_positive_delta_require_existing_billing_baseline():
    first = decision(previous={**BASELINE, "billing_ready": False})
    second = decision()
    assert first.lease == second.lease
    assert first.lease["lease_observed_at"] == NOW
    assert first.eligible and first.charge == 0
    assert second.eligible and second.charge == 6
    assert decision(up="10", down="30").charge == 0


@pytest.mark.parametrize("changes", [
    {"billing": False}, {"revision": 6}, {"credential": "rotated-digest"}, {"credential": None},
])
def test_technical_lease_observation_stays_separate_from_billing_gate(changes):
    result = decision(**changes)
    assert result.lease["lease_expires_at"] == LATER
    assert not result.eligible and result.charge == 0
