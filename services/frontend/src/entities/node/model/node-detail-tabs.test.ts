import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NODE_DETAIL_TABS, validNodeDetailTab } from './node-detail-tabs'

test('node detail links accept only known tabs and fall back to overview', () => {
  for (const tab of NODE_DETAIL_TABS) assert.equal(validNodeDetailTab(tab), tab)
  for (const bad of [null, '', 'other', 'OVERview', '../../nodes', 'registry/x']) {
    assert.equal(validNodeDetailTab(bad), 'overview')
  }
})

test('primary navigation groups existing Core and registry deep links', async () => {
  const { NODE_PRIMARY_TABS, primaryNodeTab } = await import('./node-detail-tabs')
  assert.deepEqual([...NODE_PRIMARY_TABS], ['overview', 'operations', 'diagnostics'])
  for (const tab of ['cores', 'xray', 'blazecore', 'tls'] as const) assert.equal(primaryNodeTab(tab), 'operations')
  assert.equal(validNodeDetailTab('registry'), 'cores', 'retired Node registry bookmark opens Core settings')
})
