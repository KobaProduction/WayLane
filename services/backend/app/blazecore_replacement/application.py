from dataclasses import replace
from uuid import uuid4

from .domain import (
    PREPARE_SECONDS,
    SWITCH_SECONDS,
    Action,
    Artifact,
    Conflict,
    Operation,
    Report,
    allowed_to_confirm,
    busy,
    current_phase,
    exact_candidate,
    prepared_proof,
    ready_baseline,
    reviewed_baseline,
    verified_rollback,
)
from .ports import ReleaseReplacementStore


class Replacement:
    def __init__(self, store: ReleaseReplacementStore, now: int) -> None:
        self.store, self.now = store, now

    async def prepare(self, node: str, actor: int, generation: int, revision: int, artifact: Artifact) -> Operation:
        baseline = await self.store.lock_baseline(node)
        ready_baseline(baseline, generation, revision)
        current = await self.store.current(node, lock=True)
        if busy(current, self.now):
            raise Conflict("replacement_in_progress")
        op = Operation(str(uuid4()), actor, "preparing", baseline, artifact, self.now + PREPARE_SECONDS)
        return await self._write(op)

    async def confirm(self, node: str, operation_id: str, actor: int, fingerprint: str) -> Operation:
        baseline = await self.store.lock_baseline(node, activation=True)
        op = await self._operation(node, operation_id)
        allowed_to_confirm(op, self.now, actor, fingerprint)
        reviewed_baseline(op, baseline)
        return await self._write(replace(op, phase="confirming", commit_deadline=min(op.expires_at, self.now + SWITCH_SECONDS)))

    async def dispatch(self, node: str, *, may_activate: bool) -> tuple[Operation, Action] | None:
        active = await self.store.current(node)
        if not active or current_phase(active, self.now) not in {"preparing", "confirming"}:
            return None
        confirming = active.phase == "confirming"
        if confirming and (not may_activate or active.confirm_delivery == "legacy_unknown"):
            return None
        baseline = await self.store.lock_baseline(node, activation=confirming)
        current = await self._operation(node, active.operation_id)
        if current != active or current.baseline != baseline:
            return None
        if confirming:
            # Keep the first evidence durable before sending. A fresh socket may replay
            # this same reviewed operation, not a new command or an extended deadline.
            if current.confirm_delivery == "never":
                current = await self._write(replace(current, confirm_delivery="possible"))
            return current, "confirm"
        return current, "prepare"

    async def report(
        self, node: str, generation: int, action: Action, result: Report, *, confirm_sent_on_session: bool = False,
    ) -> Operation:
        baseline = await self.store.lock_baseline(node, activation=action == "confirm")
        op = await self._operation(node, result.operation_id)
        if op.baseline.generation != generation:
            raise Conflict("baseline_changed")
        reviewed_baseline(op, baseline)
        if action == "prepare":
            return await self._prepared(op, result)
        if not confirm_sent_on_session or op.confirm_delivery != "possible":
            raise Conflict("invalid_switch_receipt")
        return await self._completed(op, result)

    async def _prepared(self, op: Operation, result: Report) -> Operation:
        if current_phase(op, self.now) != "preparing":
            raise Conflict("replacement_not_preparing")
        if result.status == "failed":
            return await self._write(replace(op, phase="failed", reason="preflight_failed"))
        if result.status != "prepared" or not prepared_proof(op, result):
            raise Conflict("invalid_prepare_receipt")
        return await self._write(replace(op, phase="prepared", prepared_fingerprint=result.prepared_fingerprint,
                                         executable_digest=result.executable_digest))

    async def _completed(self, op: Operation, result: Report) -> Operation:
        if op.phase not in {"confirming", "rollback_unknown"} or result.prepared_fingerprint != op.prepared_fingerprint:
            raise Conflict("invalid_switch_receipt")
        if result.status == "running" and exact_candidate(op, result):
            await self.store.adopt(op, result)
            return await self._write(replace(op, phase="reconciling", result_generation=result.applied_generation,
                                             result_profile_revision=result.profile_revision, result_epoch=result.runtime_epoch,
                                             result_native_generation=result.native_generation))
        rolled_back = result.status == "rolled_back" and verified_rollback(op, result)
        if rolled_back:
            return await self._write(replace(op, phase="rolled_back", reason="prior_runtime_confirmed"))
        reason = "replacement_commit_expired" if result.failure_code == "replacement_commit_expired" else "switch_unverified"
        return await self._write(replace(op, phase="rollback_unknown", reason=reason))

    async def _operation(self, node: str, operation_id: str) -> Operation:
        current = await self.store.current(node, lock=True)
        if not current or current.operation_id != operation_id:
            raise Conflict("replacement_changed")
        return current

    async def _write(self, op: Operation) -> Operation:
        await self.store.save(op)
        await self.store.commit()
        return op
