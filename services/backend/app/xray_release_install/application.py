"""Keep a staged install independent from the serving generation until Node proves the result."""

from dataclasses import replace
from uuid import uuid4

from .domain import (
    COMMIT_SECONDS,
    MAX_GENERATION,
    PREPARE_SECONDS,
    Action,
    Artifact,
    Baseline,
    Conflict,
    Operation,
    Phase,
    Report,
    allowed_to_confirm,
    available_to_start,
    current_phase,
    measured_rollback,
    measured_running,
    prepared,
    reviewed,
    same_serving_configuration,
)
from .ports import InstallStore


class Install:
    def __init__(self, store: InstallStore, now: int) -> None:
        self.store, self.now = store, now

    async def prepare(self, node: str, actor: int, expected: int, release_id: str, artifact: Artifact) -> Operation:
        baseline = await self.store.lock_baseline(node)
        if baseline.generation != expected or expected >= MAX_GENERATION:
            raise Conflict("baseline_changed")
        if baseline.prior_image == artifact.image:
            raise Conflict("already_installed")
        if not available_to_start(await self.store.lock_operation(node), self.now):
            raise Conflict("replacement_in_progress")
        op = Operation(str(uuid4()), actor, "preparing", baseline, release_id, artifact, self.now + PREPARE_SECONDS)
        return await self._write(op)

    async def confirm(self, node: str, operation_id: str, actor: int, fingerprint: str) -> Operation:
        baseline = await self.store.lock_baseline(node)
        op = await self._match(node, operation_id)
        allowed_to_confirm(op, self.now, actor, fingerprint)
        reviewed(op, baseline)
        await self.store.reserve(op)
        return await self._write(replace(op, phase="confirming", commit_deadline=min(op.expires_at, self.now + COMMIT_SECONDS)))

    async def dispatch(self, seen: Operation) -> tuple[Operation, Action] | None:
        confirming = seen.phase == "confirming"
        baseline = await self.store.lock_baseline(seen.baseline.node_uuid,
                                                  reservation=seen.operation_id if confirming else None)
        op = await self._match(seen.baseline.node_uuid, seen.operation_id)
        if op != seen:
            return None
        if confirming:
            return await self._dispatch_confirm(op, baseline)
        reviewed(op, baseline)
        return (op, "prepare") if current_phase(op, self.now) == "preparing" else None

    async def _dispatch_confirm(self, op: Operation, baseline: Baseline) -> tuple[Operation, Action] | None:
        if op.dispatched:
            return None
        same_serving_configuration(op, baseline)
        if current_phase(op, self.now) == "expired":
            await self._release_undispatched(op, "expired", "commit_not_dispatched")
            return None
        if baseline != op.baseline:
            await self._release_undispatched(op, "failed", "certificate_changed")
            return None
        return await self._write(replace(op, dispatched=True)), "confirm"

    async def _release_undispatched(self, op: Operation, phase: Phase, reason: str) -> None:
        # The exact held generation was never sent. Releasing it enables
        # deferred TLS updates and revocations without claiming any cutover.
        await self.store.release(op)
        await self._write(replace(op, phase=phase, reason=reason))

    async def report(self, node: str, generation: int, action: Action, result: Report) -> Operation:
        reserved = result.operation_id if action != "prepare" else None
        baseline = await self.store.lock_baseline(node, reservation=reserved)
        op = await self._match(node, result.operation_id)
        if action == "prepare":
            reviewed(op, baseline, generation)
            return await self._prepared(op, result)
        same_serving_configuration(op, baseline, generation)
        return await self._completed(op, action, result)

    async def _prepared(self, op: Operation, result: Report) -> Operation:
        if current_phase(op, self.now) != "preparing":
            raise Conflict("replacement_not_preparing")
        if result.status == "failed":
            return await self._write(replace(op, phase="failed", reason="preflight_failed"))
        if not prepared(op, result):
            raise Conflict("invalid_prepare_receipt")
        return await self._write(replace(op, phase="prepared", prepared_fingerprint=result.prepared_fingerprint,
                                         prepared_prior_image=result.prior_image))

    async def _completed(self, op: Operation, action: Action, result: Report) -> Operation:
        if not self._may_complete(op, action) or op.prepared_fingerprint != result.prepared_fingerprint:
            raise Conflict("invalid_switch_receipt")
        if measured_running(op, result):
            await self.store.adopt(op)
            return await self._write(replace(op, phase="running", result_generation=op.target_generation,
                                             result_version=result.version))
        not_started = action == "observe" and result.status == "failed" and result.error_code == "xray_release_not_started"
        if (result.status == "rolled_back" or not_started) and measured_rollback(op, result):
            await self.store.release(op)
            reason = "commit_not_started" if not_started else "prior_runtime_confirmed"
            return await self._write(replace(op, phase="rolled_back", reason=reason))
        return await self._write(replace(op, phase="rollback_unknown", reason="switch_unverified"))

    def _may_complete(self, op: Operation, action: Action) -> bool:
        if not op.dispatched or op.commit_deadline is None:
            return False
        if action == "observe":
            return op.phase in {"confirming", "rollback_unknown"} and self.now >= op.commit_deadline
        return op.phase == "confirming"

    async def _match(self, node: str, operation_id: str) -> Operation:
        op = await self.store.lock_operation(node)
        if op is None or op.operation_id != operation_id:
            raise Conflict("replacement_changed")
        return op

    async def _write(self, op: Operation) -> Operation:
        await self.store.save(op)
        await self.store.commit()
        return op
