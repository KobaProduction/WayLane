"""Orchestrate one preflight per node; guarded writes go through the caller's transaction."""

from collections.abc import Callable, Set as AbstractSet

from .domain import (
    ApplyConflict,
    InvalidAssignment,
    RevisionKey,
    can_advance_renewal,
    parsed_receipt,
    preview_expired,
    require_live_renewal,
    require_non_disruptive,
    target_matches,
)
from .ports import AssignmentTarget, CertificateStore, PlanStore, ProfileStore, Row


async def assign_saved(target: AssignmentTarget, key: RevisionKey, operation: str | None):
    source = await target.source(key.config_id)
    if source is None:
        raise InvalidAssignment("Saved BlazeCore configuration was not found")
    if source["revision"] != key.config_revision:
        raise InvalidAssignment("Saved configuration changed; reload before applying")
    if operation:
        target.verify_modern(source)
    elif target.is_modern(source):
        raise InvalidAssignment("Use a confirmed apply plan for a BlazeCore JSON v1 document")
    previous = None
    if operation:
        receipt = await target.lookup_receipt(key.config_id, operation)
        if revision := receipt.get("rollback_revision"):
            previous = await target.previous_profile(key, revision)
    entries = (target.archived_entries(previous) if previous
               else await target.compiled_entries(source, document_v1=operation is not None))
    return await target.submit(key, operation, entries, previous or source)


PREVIEW_SECONDS = 120
RENEWAL_POLL_SECONDS = 5
RENEWAL_RETRY_SECONDS = 60


class CheckedApply:
    def __init__(self, plans: PlanStore, profiles: ProfileStore, *, clock: Callable[[], int],
                 new_operation: Callable[[], str], allowed_errors: AbstractSet[str]):
        self.plans, self.profiles = plans, profiles
        self.clock, self.new_operation, self.allowed_errors = clock, new_operation, allowed_errors

    def reject_legacy(self, profile: Row | None) -> None:
        if self.profiles.protected_legacy(profile):
            raise ApplyConflict("An existing legacy BlazeCore profile cannot be replaced by Hot Swap")

    async def previous(self, node: str, config_id: str, generation: int, revision: int) -> Row:
        saved = await self.profiles.previous(node, config_id, generation, revision)
        if saved is None:
            raise ApplyConflict("Previous profile is no longer available")
        return saved

    async def reject_queued(self, node: str, generation: int) -> None:
        if await self.plans.has_queued(node, generation):
            raise ApplyConflict("A confirmed BlazeCore apply is already queued for this Node")

    async def prepare(self, key: RevisionKey, rollback: int | None):
        if not await self.profiles.lock_running(key.node, key.generation):
            raise ApplyConflict("Node generation changed")
        await self.reject_queued(key.node, key.generation)
        profile = await self.profiles.active(key.node)
        self.reject_legacy(profile)
        if not target_matches(await self.profiles.targets(), key, require_generation=False):
            raise ApplyConflict("Node unavailable or unsupported")
        source = await self.profiles.source(key.config_id)
        if not source or source["revision"] != key.config_revision:
            raise ApplyConflict("Configuration changed")
        if not self.profiles.is_modern(source):
            raise ApplyConflict("Hot Swap requires a modern BlazeCore JSON v1 document")
        entries = await self._candidate_entries(key, rollback, profile, source)
        candidate = await self.profiles.candidate(profile, entries, key.profile_revision)
        operation = self.new_operation()
        await self.plans.replace_preview(key, operation, self.clock() + PREVIEW_SECONDS, rollback, candidate)
        return {"operation_id": operation, "status": "checking"}

    async def _candidate_entries(self, key: RevisionKey, rollback: int | None, profile: Row | None, source: Row):
        if not rollback:
            return await self.profiles.entries(source)
        if not profile or profile["source_config_id"] != key.config_id:
            raise ApplyConflict("Assignment changed")
        saved = await self.previous(key.node, key.config_id, key.generation, rollback)
        return self.profiles.archived_entries(saved)

    async def lookup(self, config_id: str, operation: str):
        plan = await self.plans.lookup(config_id, operation)
        if not plan or preview_expired(plan, self.clock()):
            raise ApplyConflict("Plan expired or superseded")
        return {"operation_id": operation, "status": plan["status"], **(plan["receipt"] or {})}

    async def replay(self, key: RevisionKey, operation: str):
        row = await self.plans.replayable(key, operation)
        if row:
            return {"generation": row["generation"], "revision": row["profile_revision"] + 1,
                    "status": "pending" if row["status"] == "queued" else row["status"]}
        return None

    async def before_assignment(self, key: RevisionKey, operation: str, confirm_disruption: bool):
        previous = await self.replay(key, operation)
        if previous:
            return previous
        plan = await self.lookup(key.config_id, operation)
        require_non_disruptive(plan, confirmed=confirm_disruption)
        return None

    async def consume(self, key: RevisionKey, operation: str, profile: Row | None, entries: list):
        self.reject_legacy(profile)
        plan = await self.plans.lock_ready(key, operation, self.clock())
        if not target_matches(await self.profiles.targets(), key, require_generation=True):
            raise ApplyConflict("Node capability or assignment changed")
        if not plan or not self.plans.candidate_matches(
            plan, await self.profiles.candidate(profile, entries, key.profile_revision)
        ):
            raise ApplyConflict("Preflight expired or candidate changed")
        revision = key.config_revision
        if rollback := plan["receipt"].get("rollback_revision"):
            saved = await self.previous(key.node, key.config_id, key.generation, rollback)
            revision = saved["source_config_revision"]
        await self.profiles.remember_active(profile)
        await self.plans.queue(operation)
        return revision

    async def pending(self, node: str, generation: int):
        row = await self.plans.pending(node, generation)
        return row if row and not preview_expired(row, self.clock()) else None

    async def receive(self, node: str, generation: int, data: dict):
        operation, status, receipt = parsed_receipt(data, self.allowed_errors)
        await self.plans.store_receipt(node, generation, operation, status, receipt)


class CertificateRenewal:
    """Refresh only the deployed revision. Never consume a different operator's preview."""

    def __init__(self, checked: CheckedApply, store: CertificateStore):
        self.checked = checked
        self.store = store

    async def refresh(self, node: str, generation: int) -> None:
        running = await self.checked.profiles.lock_running(node, generation)
        profile = await self.store.lock_due(node, generation)
        if not profile:
            return
        if not running or not profile["source_config_id"] or not profile["tls_references"]:
            await self.store.schedule(node, RENEWAL_RETRY_SECONDS)
            return
        key = RevisionKey(node, profile["source_config_id"], generation, profile["revision"],
                          profile["source_config_revision"])
        plan = await self.checked.pending(node, generation)
        if not can_advance_renewal(plan, profile["tls_refresh_operation"]):
            await self.store.schedule(node, RENEWAL_POLL_SECONDS)
            return
        entries = await self.store.renewed_entries(profile)
        if entries is None:
            await self.store.schedule(node, None)
            return
        await self._advance(key, profile, entries, plan)

    async def _advance(self, key: RevisionKey, profile: Row, entries: list, plan: Row | None) -> None:
        candidate = await self.checked.profiles.candidate(profile, entries, key.profile_revision)
        plans = self.checked.plans
        if plan and plan["status"] == "ready" and plans.candidate_matches(plan, candidate):
            require_live_renewal(plan["receipt"] or {})
            await self.checked.consume(key, plan["operation_id"], profile, entries)
            await self.store.publish(key, profile, entries)
            return
        operation = self.checked.new_operation()
        await self.store.schedule(key.node, RENEWAL_POLL_SECONDS, operation=operation)
        await plans.replace_preview(key, operation, self.checked.clock() + PREVIEW_SECONDS, None, candidate)
