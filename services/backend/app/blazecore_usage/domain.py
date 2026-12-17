"""Private BlazeCore lease observations and deltas, before transport or database writes."""

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from uuid import UUID


@dataclass(frozen=True, slots=True)
class Observation:
    revision: str
    applied_sync_id: str | None
    expires_at: str | None


@dataclass(frozen=True, slots=True)
class UsageSample:
    subscription: UUID
    uplink: str
    downlink: str
    expires_at: str | None


@dataclass(frozen=True, slots=True)
class UsageSnapshot:
    revision: str
    sync_id: str | None
    runtime_generation: str
    subjects: tuple[UsageSample, ...]


@dataclass(frozen=True, slots=True)
class SampleDecision:
    lease: dict[str, Any] = field(repr=False)
    eligible: bool
    charge: int


def observed_lease(previous: Mapping[str, Any], receipt: Observation, now: datetime) -> dict[str, Any]:
    """An empty result preserves evidence when a more recent native receipt is still outstanding."""
    cleared = {"lease_expires_at": None, "confirmed_profile_revision": None, "lease_observed_at": None,
               "confirmed_credential_digest": None}
    expires_at = receipt.expires_at
    if expires_at is None:
        return cleared
    expected = previous["issued_revision"]
    if expected is not None and int(receipt.revision) < int(expected):
        return {}
    if (expected is not None and int(receipt.revision) == int(expected)
            and (previous["issued_profile_revision"] is None or
                 (receipt.applied_sync_id is not None and receipt.applied_sync_id == previous["issued_sync_id"]))
            and expires_at == previous["issued_expiry"] and int(expires_at) > int(now.timestamp())):
        return {"lease_expires_at": expires_at, "confirmed_profile_revision": previous["issued_profile_revision"],
                "lease_observed_at": now, "confirmed_credential_digest": previous["issued_credential_digest"]}
    return cleared


def decide_sample(previous: Mapping[str, Any], receipt: Observation, now: datetime, uplink: str, downlink: str,
                  *, billing_enabled: bool, active_profile_revision: int | None,
                  admitted_credential_digest: str | None) -> SampleDecision | None:
    up = int(uplink) - int(previous["uplink"])
    if up < 0:
        return None
    down = int(downlink) - int(previous["downlink"])
    if down < 0:
        return None
    evidence = observed_lease(previous, receipt, now)
    lease = evidence.get("lease_expires_at", previous["lease_expires_at"])
    confirmed = evidence.get("confirmed_profile_revision", previous["confirmed_profile_revision"])
    eligible = (billing_enabled and admitted_credential_digest is not None and bool(lease)
                and int(lease) > int(now.timestamp()) and confirmed == active_profile_revision
                and evidence.get("confirmed_credential_digest", previous["confirmed_credential_digest"])
                == admitted_credential_digest)
    charge = up + down if eligible and previous["billing_ready"] else 0
    return SampleDecision(lease=evidence, eligible=eligible, charge=charge)
