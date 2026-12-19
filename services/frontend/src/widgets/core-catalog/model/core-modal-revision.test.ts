import { test } from 'node:test'
import assert from 'node:assert/strict'
import { numericCoreRevision, numericCoreWriteFence } from '@/entities/core-config'
import type { CoreResponse } from '@/shared/api/generated'
import { catalogModalSaveBlock } from './core-modal-model'

function item(id: number, revision: number | undefined): CoreResponse & { revision?: number } {
  return {
    id, revision, name: 'Local test config', type: 'xray', config: {},
    created_at: '2026-12-17T00:00:00Z', exclude_inbound_tags: [], fallbacks_inbound_tags: [],
  }
}

test('the legacy-layout modal requires and preserves the exact opened Core revision', () => {
  const opening = item(15, 3)
  const target = { id: opening.id, revision: numericCoreRevision(opening) }
  assert.equal(catalogModalSaveBlock(target, true, [opening]), undefined)
  assert.equal(catalogModalSaveBlock(target, true, [item(15, 4)]), 'coreEditor.session.serverChanged')
  assert.equal(catalogModalSaveBlock(target, true, [item(22, 3)]), 'nodes.infrastructure.configurationMissing')
  assert.deepEqual(numericCoreWriteFence(false, target.revision), { expected_revision: 3 })
})

test('opening an edit without a valid backend revision never defers to a later head', () => {
  const target = { id: 15, revision: numericCoreRevision(item(15, undefined)) }
  assert.equal(catalogModalSaveBlock(target, true, [item(15, 4)]), 'coreEditor.session.revisionUnavailable')
  assert.equal(numericCoreWriteFence(false, target.revision), null)
  assert.equal(catalogModalSaveBlock(null, false, []), undefined)
})
