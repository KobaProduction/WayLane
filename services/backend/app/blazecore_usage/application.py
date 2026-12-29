"""Reconcile observations and quota changes in a single committed transaction."""

from collections.abc import Callable, Mapping
from datetime import datetime
from typing import Any
from uuid import UUID

from app.blazecore_usage.domain import Observation, UsageSnapshot, decide_sample
from app.blazecore_usage.ports import ScopedUsageStore, UsageStore


async def reconcile_scopes(store: ScopedUsageStore, report, clock: Callable[[], datetime]) -> bool:
    subjects = {row[0] for scope in report.scopes.values() for row in scope.usage}
    active = await store.lock_report(tuple(subjects))
    if not active:
        return False
    now = clock()
    # Verify the full set against the same pre-charge admission state.
    if subjects:
        verified = await store.verified_scopes(report, now)
        await store.account_scopes(verified, now)
    await store.account_peers(now)
    await store.commit()
    return True


async def _apply_observations(
    store: UsageStore, snapshot: UsageSnapshot, cursors: dict[UUID, Mapping[str, Any]],
    profile_revision: int | None, admitted: dict[UUID, str], now: datetime,
) -> bool:
    quota_reached = False
    for sample in snapshot.subjects:
        previous = cursors.get(sample.subscription)
        if previous is None:
            continue
        decision = decide_sample(
            previous, Observation(snapshot.revision, snapshot.sync_id, sample.expires_at), now, sample.uplink,
            sample.downlink, active_profile_revision=profile_revision,
            admitted_credential_digest=admitted.get(sample.subscription),
        )
        if decision is None:
            continue
        if decision.charge:
            quota_reached = await store.charge(sample.subscription, decision.charge, now) or quota_reached
        await store.record(sample, decision, now)
    return quota_reached


async def reconcile_usage(store: UsageStore, snapshot: UsageSnapshot, clock: Callable[[], datetime]) -> bool:
    active = await store.lock_report(tuple(sample.subscription for sample in snapshot.subjects))
    if not active:
        return False
    cursors = await store.lock_cursors()
    now = clock()
    revision, admitted = await store.eligible_profile(snapshot.runtime_generation, now)
    if await _apply_observations(store, snapshot, cursors, revision, admitted, now):
        await store.request_reconcile()
    await store.account_peers(now)
    await store.commit()
    return True
