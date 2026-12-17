import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  classifyXrayAcknowledgement, isXrayIntentCurrent, prepareXrayIntent, reconcileXrayDeployment,
  type XrayAssignmentTarget, type XrayAssignmentsInput, type XrayDeployment,
} from './xray-assignment-contract'

const input: XrayAssignmentsInput = { coreId: 7, revision: 3, canApply: true, blocked: false }
const target: XrayAssignmentTarget = {
  node_uuid: 'test-node', display_name: 'Local', registration_status: 'approved', runtime_status: 'running',
  generation: 10, applied_generation: 10, apply_available: true,
}
const intent = prepareXrayIntent(input, target)!
const operationId = '93b1f024-0e22-4367-8901-d4c2ed44f2bd'
const uncertain: XrayDeployment = { intent, operationId, status: 'verifying' }
const observed = { matched: true, operation_id: operationId, saved_revision: 3, node_uuid: target.node_uuid, source_core_id: 7, action: 'deploy', generation: 11, applied_generation: 11, runtime_status: 'running' }

test('a pinned confirmation requires permission, settled approved target, and a clean, positive saved revision', () => {
  assert.deepEqual(intent, { coreId: 7, revision: 3, nodeUuid: 'test-node', displayName: 'Local', generation: 10, intendedGeneration: 11 })
  for (const props of [{ canApply: false }, { blocked: true }, { revision: null }, { revision: 0 }, { coreId: 0 }]) {
    assert.equal(prepareXrayIntent({ ...input, ...props }, target), null)
  }
  for (const state of [
    { apply_available: undefined }, { apply_available: false }, { generation: 0 }, { generation: Number.MAX_SAFE_INTEGER },
    { applied_generation: 9 }, { runtime_status: 'pending' }, { runtime_status: 'stopped' },
    { runtime_status: 'error' }, { registration_status: 'revoked' },
  ]) assert.equal(prepareXrayIntent(input, { ...target, ...state }), null)
  assert.equal(isXrayIntentCurrent(intent, input, [target]), true)
  assert.equal(isXrayIntentCurrent(intent, { ...input, revision: 4 }, [target]), false)
  assert.equal(isXrayIntentCurrent(intent, input, [{ ...target, generation: 11, applied_generation: 11 }]), false)
})

test('queued HTTP never proves application and malformed acknowledgement stays uncertain', () => {
  assert.equal(classifyXrayAcknowledgement({ status: 'queued', queued_nodes: 1, operation_id: operationId }, operationId), 'queued')
  for (const receipt of [{ status: 'running', queued_nodes: 1 }, { status: 'queued', queued_nodes: 0 }, null, {}]) {
    assert.equal(classifyXrayAcknowledgement(receipt, operationId), 'verifying')
  }
})

test('only exact deployed source/action/generation plus matching running report confirms Xray', () => {
  for (const receipt of [
    null, { ...observed, saved_revision: 4 },
    { ...observed, operation_id: 'other' }, { ...observed, node_uuid: 'unrelated' }, { ...observed, generation: 10 }, { ...observed, applied_generation: 10 },
    { ...observed, source_core_id: undefined }, { ...observed, action: undefined },
    { ...observed, runtime_status: undefined },
  ]) assert.equal(reconcileXrayDeployment(uncertain, receipt), uncertain)
  assert.equal(reconcileXrayDeployment(uncertain, { matched: false }).status, 'unmatched')
  assert.equal(reconcileXrayDeployment(uncertain, { ...observed, runtime_status: 'pending' }).status, 'queued')
  assert.equal(reconcileXrayDeployment(uncertain, { ...observed, runtime_status: 'error' }).status, 'failed')
  assert.equal(reconcileXrayDeployment(uncertain, observed).status, 'applied')
  for (const receipt of [
    { ...observed, generation: 12 }, { ...observed, source_core_id: 9 },
    { ...observed, action: 'reconfigure' }, { ...observed, source_core_id: null },
  ]) assert.equal(reconcileXrayDeployment(uncertain, receipt).status, 'superseded')
})
