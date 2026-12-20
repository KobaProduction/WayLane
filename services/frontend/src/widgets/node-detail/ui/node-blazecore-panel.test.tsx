import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blazeDocumentTransport, blazeTargetBlock } from '../model/blaze-node-profile'

test('document transport is not inferred from the old native or document flags alone', () => {
  const ordinary = ['blazecore.native-config', 'blazecore.document.v1']
  assert.equal(blazeDocumentTransport(ordinary), false)
  assert.equal(blazeDocumentTransport(['blazecore.swap.v1']), false)
  assert.equal(blazeDocumentTransport([...ordinary, 'blazecore.swap.v1']), true)
})

test('saved assignment prefilter matches both current revisions and reports blocked legacy targets', () => {
  const target = { node_uuid: 'node-a', display_name: 'Local test node', generation: 4, profile_revision: 9 }
  assert.equal(blazeTargetBlock({}, target), 'legacySavedDocument')
  assert.equal(blazeTargetBlock({ targets: [] }, target), 'nodeUnavailable')
  assert.equal(blazeTargetBlock({ targets: [], blocked: [{ ...target, reason: 'legacyProfile' }] }, target), 'legacyProfile')
  assert.equal(blazeTargetBlock({ targets: [{ ...target, generation: 5 }] }, target), 'staleNode')
  assert.equal(blazeTargetBlock({ targets: [{ ...target, profile_revision: 10 }] }, target), 'staleNode')
  assert.equal(blazeTargetBlock({ targets: [target] }, target), null)
})
