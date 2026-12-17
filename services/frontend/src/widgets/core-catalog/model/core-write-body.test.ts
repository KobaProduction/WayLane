import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coreWriteBody } from './core-write-body'

test('editor save keeps Xray inbound tags but excludes them from WireGuard payloads', () => {
  const values = { name: ' Example ', config: '{}', fallback_id: ['fb'], excluded_inbound_ids: ['skip'], restart_nodes: true }
  const doc = { inbounds: [] }
  const xray = coreWriteBody({ ...values, type: 'xray' }, doc)
  const wg = coreWriteBody({ ...values, type: 'wg' }, doc)
  assert.deepEqual(xray, { name: 'Example', type: 'xray', config: doc, fallbacks_inbound_tags: ['fb'], exclude_inbound_tags: ['skip'] })
  assert.deepEqual(wg, { name: 'Example', type: 'wg', config: doc, fallbacks_inbound_tags: [], exclude_inbound_tags: [] })
})
