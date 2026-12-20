import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BlazeAssignment, BlazeTarget } from '@/features/apply-core-profile'
import { assignmentCatalog, xrayAssignmentLink } from './assignment-catalog'

const node: BlazeTarget = { node_uuid: 'one', display_name: 'Local', generation: 1, profile_revision: 3 }
const saved: BlazeAssignment = { ...node, source_config_revision: 2, applied_revision: 3, status: 'applied' }

test('a current assignment can be planned only against the observed runtime generation and revision', () => {
  assert.deepEqual(assignmentCatalog({ items: [saved] }, 4).eligible, [])
  assert.deepEqual(assignmentCatalog({ items: [saved], targets: [{ ...node, generation: 2 }] }, 4).eligible, [])
  assert.deepEqual(assignmentCatalog({ items: [saved], targets: [{ ...node, profile_revision: 2 }] }, 4).eligible, [])
  assert.deepEqual(assignmentCatalog({ items: [saved], targets: [node] }, 2).eligible, [])
  assert.deepEqual(assignmentCatalog({ items: [saved], targets: [node] }, 4).eligible, [saved])
})

test('legacy rows without a generation remain visible without arming another apply', () => {
  const legacy = { ...saved, generation: undefined } as unknown as BlazeAssignment
  const malformedTarget = { ...node, generation: undefined } as unknown as BlazeTarget
  for (const targets of [undefined, [node], [malformedTarget]]) {
    const listing = assignmentCatalog({ items: [legacy], targets }, 4)
    assert.deepEqual(listing.assignments, [legacy])
    assert.equal(listing.matchesTarget(legacy), false)
    assert.deepEqual(listing.eligible, [])
  }
})

test('new targets and pending confirmations never shadow or repeat assignments', () => {
  const fresh = { ...node, node_uuid: 'two' }
  const pending = { ...saved, status: 'pending' }
  const listing = assignmentCatalog({ items: [pending], targets: [node, fresh] }, 4)
  assert.deepEqual(listing.availableTargets, [fresh])
  assert.deepEqual(listing.eligible, [])
})

test('shared editor exposes only compatible Xray targets at the saved revision and keeps previous assignments visible', () => {
  const available = { node_uuid: 'one', display_name: 'Local', ready: true, runtime_status: 'running', source_revision: null }
  const assigned = { ...available, node_uuid: 'two', source_revision: 1, ready: false, runtime_status: 'pending' }
  const xray = { config_id: 'doc', revision: 3, compatible: true, nodes: [available, assigned] }
  const view = assignmentCatalog({ xray }, 3)
  assert.deepEqual(view.availableXray, [available])
  assert.deepEqual(view.assignedXray, [assigned])
  assert.equal(xrayAssignmentLink(available, xray, 3), '/nodes/registry/one?config=doc&revision=3')
  assert.equal(xrayAssignmentLink(assigned, xray, 3), null)
  for (const changed of [{ ...xray, compatible: false }, { ...xray, revision: 4 }]) {
    const next = assignmentCatalog({ xray: changed }, 3)
    assert.deepEqual(next.assignedXray, [assigned])
    assert.deepEqual(next.availableXray, [])
  }
})
