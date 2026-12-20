import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assignmentRequest } from './assignment-target'
import {
  assignmentError, confirmRequest, isUnresolvedAssignment, observeSubmission, planErrorCode, planModes, previewChangeGroups, previewReceipt, submittedReceipt,
  type AssignmentPlan, type Plan,
} from './assignment-receipt'

const item = {
  node_uuid: 'test-node', display_name: 'Local', generation: 3, profile_revision: 7,
  source_config_revision: 2, applied_revision: 7, status: 'applied',
}

test('reapplying a saved document pins the server generation and both revisions', () => {
  assert.deepEqual(assignmentRequest(item, 4), {
    node_uuid: 'test-node', expected_generation: 3, expected_profile_revision: 7, expected_config_revision: 4,
  })
  assert.equal(assignmentRequest(item, 2), null)
  assert.ok(assignmentRequest({ ...item, restore: true, rollback_revision: 6 }, 2))
  assert.equal(assignmentRequest({ ...item, generation: 0 }, 4), null)
  assert.equal(assignmentRequest({ ...item, status: 'pending' }, 4), null)
  assert.ok(assignmentRequest({ ...item, status: 'failed' }, 2))
})

test('first assignment includes a zero revision for a new node profile', () => {
  const request = assignmentRequest({ node_uuid: 'new', display_name: 'Local', generation: 1, profile_revision: 0 }, 3)
  assert.equal(request?.expected_profile_revision, 0)
  assert.equal(request?.expected_config_revision, 3)
})

const preview = {
  status: 'ready', operation_id: 'ticket', mode: 'swap', epoch: 'runtime-1',
  native_generation: '18446744073709551614', disruptive: false,
} as const
const appliedReceipt = { operation_id: 'ticket', status: 'applied', epoch: 'runtime-1', native_generation: '18446744073709551615' } as const
const pending: AssignmentPlan = {
  target: item, plan: { operation_id: 'ticket', status: 'checking' }, expiresAt: 120000,
}

test('show only a mode confirmed by the current node, never infer swap from a channel', () => {
  for (const mode of ['patch', 'reload', 'swap', 'unchanged'] as const) {
    const plan = previewReceipt(pending, { ...preview, mode })
    assert.equal(plan.plan.status, 'ready')
    assert.equal(plan.plan.mode, mode)
    assert.equal(planModes[mode].title, ({ patch: 'Hot Patch', reload: 'Hot Reload', swap: 'Hot Swap', unchanged: '' })[mode])
    assert.deepEqual(confirmRequest(plan, 4, false, 119999), {
      ...assignmentRequest(item, 4), operation_id: 'ticket', confirm_disruption: false,
    })
  }
  for (const overrides of [
    { mode: undefined }, { mode: 'unexpected' }, { mode: 'toString' }, { epoch: '' },
    { disruptive: undefined }, { native_generation: '' }, { native_generation: '0' },
    { native_generation: '18446744073709551616' }, { epoch: 3 }, { operation_id: 'another-node' },
    { rollback_revision: 3 },
  ]) {
    const plan = previewReceipt(pending, { ...preview, ...overrides } as Plan)
    assert.equal(plan.plan.status, 'error')
    assert.equal(confirmRequest(plan, 4, true, 1), null)
  }
})

test('interruption consent and a fresh plan are both required, even for rollback', () => {
  const restoring = { ...pending, target: { ...item, restore: true, rollback_revision: 6 } }
  assert.equal(previewReceipt(restoring, preview).plan.status, 'error')
  const plan = previewReceipt(restoring, { ...preview, disruptive: true, rollback_revision: 6 })
  assert.equal(confirmRequest(plan, 4, false, 1), null)
  assert.equal(confirmRequest(plan, 4, true, 120000), null)
  assert.deepEqual(confirmRequest(plan, 4, true, 1), {
    ...assignmentRequest(restoring.target, 4), operation_id: 'ticket', confirm_disruption: true,
  })
})

test('receipts remain bound to their operation; no uncertain result permits a second submission', () => {
  const submitted = previewReceipt(pending, preview)
  const queued = submittedReceipt(submitted, { operation_id: 'ticket', status: 'queued' })
  assert.equal(queued.plan.status, 'queued')
  assert.equal(confirmRequest(queued, 4, true, 1), null)
  for (const receipt of [
    { operation_id: 'different', status: 'applied' as const }, preview,
  ]) {
    const unknown = submittedReceipt(queued, receipt)
    assert.equal(unknown.plan.error_code, 'status_unknown')
    assert.equal(confirmRequest(unknown, 4, true, 1), null)
  }
  assert.equal(submittedReceipt(queued, appliedReceipt).plan.status, 'applied')
  const rejected = submittedReceipt(queued, { operation_id: 'ticket', status: 'error', error_code: 'profile_restart_required' })
  assert.equal(rejected.plan.mode, 'swap')
  assert.equal(assignmentError(rejected.plan.error_code), 'restartRequired')
  assert.equal(planErrorCode({ status: 409 }), 'stale_profile')
  assert.equal(planErrorCode({ status: 503 }, true), 'status_unknown')
  assert.equal(assignmentError('unexpected'), 'planError')
  for (const last_error of ['profile_uncertain', 'profile_recovery_required']) {
    assert.equal(assignmentRequest({ ...item, last_error }, 4), null)
  }
})

test('closing a dialog retains only unresolved attempted operations, never an old ready action', () => {
  const ready = previewReceipt(pending, preview)
  const attempted = { ...ready, observeUntil: 180000 }
  const queued = submittedReceipt(attempted, { operation_id: 'ticket', status: 'queued' })
  const verifying = observeSubmission(attempted, null, 130000)
  const unverified = observeSubmission(verifying, null, 180000)
  const applied = submittedReceipt(queued, appliedReceipt)
  const failed = submittedReceipt(queued, { operation_id: 'ticket', status: 'error', error_code: 'profile_restart_required' })

  assert.deepEqual([pending, ready, attempted, queued, verifying, unverified, applied, failed].filter(isUnresolvedAssignment),
    [queued, verifying, unverified])
  assert.equal(isUnresolvedAssignment({ ...queued, observeUntil: undefined }), false)
  assert.equal(isUnresolvedAssignment({ ...queued, observeUntil: Infinity }), false)
  assert.equal(isUnresolvedAssignment({ ...queued, plan: { ...queued.plan, operation_id: '' } }), false)
  for (const operation of [queued, verifying, unverified]) {
    assert.equal(operation.plan.operation_id, 'ticket')
    assert.equal(confirmRequest(operation, 4, true, 1), null)
  }
})

test('unacknowledged PUT survives transient GET failure and ready or unrelated receipts', () => {
  const operation = { ...previewReceipt(pending, preview), observeUntil: 180000 }
  let observed = observeSubmission(operation, null, 119999)
  for (const receipt of [
    null, preview, { operation_id: 'other', status: 'applied' as const },
  ]) {
    observed = observeSubmission(observed, receipt, 120001)
    assert.equal(observed.plan.status, 'verifying')
    assert.equal(confirmRequest(observed, 4, true, 120001), null)
  }
  observed = observeSubmission(observed, { operation_id: 'ticket', status: 'queued' }, 120002)
  assert.equal(observed.plan.status, 'queued')
  assert.equal(observeSubmission(observed, null, 135000).plan.status, 'queued')
  assert.equal(observeSubmission(observed, null, 180000).plan.error_code, 'status_unknown')
  assert.equal(planErrorCode({ status: 403 }, true), undefined)
})

test('after expiry a manual status read may confirm apply or rollback, but not arm another write', () => {
  const restore = { ...pending, target: { ...item, restore: true, rollback_revision: 6 } }
  const operation = previewReceipt(restore, { ...preview, rollback_revision: 6 })
  const unknown = observeSubmission(operation, null, 120000)
  assert.equal(confirmRequest(unknown, 4, true, 1), null)
  assert.equal(observeSubmission(unknown, preview, 121000).plan.error_code, 'status_unknown')
  const applied = observeSubmission(unknown, appliedReceipt, 121000)
  assert.deepEqual(applied.appliedRuntime, { epoch: 'runtime-1', generation: '18446744073709551615' })
  assert.equal(applied.plan.epoch, 'runtime-1')
  assert.equal(applied.plan.status, 'applied')
  assert.equal(applied.plan.rollback_revision, 6)
  assert.equal(observeSubmission(applied, null, 121001), applied)
  const rejected = observeSubmission(unknown, {
    operation_id: 'ticket', status: 'error', error_code: 'profile_restart_required',
  }, 121000)
  assert.equal(assignmentError(rejected.plan.error_code), 'restartRequired')
  assert.equal(confirmRequest(rejected, 4, true, 1), null)
})

test('the inventory uses only declared sections and supported change labels', () => {
  const added = { section: 'routing', name: 'route/1', operation: 'added' }
  const removed = { section: 'dns', name: 'default', operation: 'removed' }
  assert.deepEqual(previewChangeGroups({
    sections: ['routing', 'dns', 'routing', 'probes'],
    objects: [removed, added, { section: 'other', name: 'never shown', operation: 'changed' },
      { section: 'routing', name: 'unknown operation', operation: 'unexpected' }],
  }), [
    { section: 'routing', objects: [added] },
    { section: 'dns', objects: [removed] },
    { section: 'probes', objects: [] },
  ])
})

test('wrong, missing, stale or overflowing terminal runtime metadata never confirms the attempted swap', () => {
  const operation = { ...previewReceipt(pending, preview), observeUntil: 180000 }
  const queued = submittedReceipt(operation, { operation_id: 'ticket', status: 'queued' })
  for (const receipt of [
    { operation_id: 'ticket', status: 'applied' as const },
    { ...appliedReceipt, operation_id: 'other' },
    { ...appliedReceipt, epoch: 'different-epoch' },
    { ...appliedReceipt, epoch: '   ' },
    { ...appliedReceipt, native_generation: preview.native_generation },
    { ...appliedReceipt, native_generation: '0' },
    { ...appliedReceipt, native_generation: '18446744073709551616' },
  ]) {
    const waiting = observeSubmission(queued, receipt, 150000)
    assert.equal(waiting.plan.status, 'queued')
    assert.equal(waiting.appliedRuntime, undefined)
    assert.equal(confirmRequest(waiting, 4, true, 150000), null)
    assert.equal(observeSubmission(waiting, receipt, 180000).plan.error_code, 'status_unknown')
  }
  assert.equal(observeSubmission(queued, appliedReceipt, 180001).plan.status, 'applied')
})

test('an unchanged receipt proves the same runtime generation, never a different runtime', () => {
  const operation = previewReceipt(pending, { ...preview, mode: 'unchanged' })
  const noChange = { ...appliedReceipt, native_generation: preview.native_generation }
  assert.equal(observeSubmission(operation, noChange, 1).plan.status, 'applied')
  assert.equal(observeSubmission(operation, appliedReceipt, 1).plan.status, 'verifying')
  assert.equal(observeSubmission(operation, { ...noChange, epoch: 'different-epoch' }, 1).plan.status, 'verifying')
})

test('a live certificate patch must preserve the native runtime generation', () => {
  const operation = previewReceipt(pending, { ...preview, mode: 'patch', sections: ['certificates'], disruptive: false })
  const live = { ...appliedReceipt, native_generation: preview.native_generation }
  assert.equal(observeSubmission(operation, live, 1).plan.status, 'applied')
  assert.equal(observeSubmission(operation, appliedReceipt, 1).plan.status, 'verifying')
})
