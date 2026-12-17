import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { CoreResponse } from '@/shared/api/generated'
import { availableConfigurationSelection, configurationCatalogState, configurationTypeLabel, filterConfigurations } from './configuration-catalog'

const fixture = (id: number, name: string, type: CoreResponse['type']): CoreResponse => ({ id, name, type, config: {}, created_at: '2026-01-01T00:00:00Z', exclude_inbound_tags: [], fallbacks_inbound_tags: [] })
const cores = [fixture(1, 'Default office', 'xray'), fixture(2, 'Remote access', 'wg'), fixture(3, 'Unknown type', null)]

test('catalog states distinguish failure with cached data from ready empty data and pending reads', () => {
  assert.equal(configurationCatalogState({ isPending: true, isError: false, hasData: false }), 'loading')
  assert.equal(configurationCatalogState({ isPending: false, isError: false, hasData: true }), 'ready')
  assert.equal(configurationCatalogState({ isPending: false, isError: true, hasData: false }), 'error')
  assert.equal(configurationCatalogState({ isPending: false, isError: true, hasData: true }), 'error')
})
test('configuration types describe saved resources without implying runtime state', () => {
  assert.deepEqual(['xray', 'wg', 'mtproto', 'singbox'].map(type => configurationTypeLabel(type as CoreResponse['type'])), ['Xray', 'WireGuard', 'MTProto', 'sing-box'])
  assert.equal(configurationTypeLabel('wg', { engine: 'amneziawg' }), 'AmneziaWG')
  assert.equal(configurationTypeLabel('wg', { engine: 'wireguard' }), 'WireGuard')
  assert.equal(configurationTypeLabel(null), null)
  assert.equal(configurationTypeLabel(undefined), null)
})
test('configuration search matches name or protocol type and preserves display order', () => {
  assert.deepEqual(filterConfigurations(cores, ' WIREguard ').map(core => core.id), [2])
  assert.deepEqual(filterConfigurations(cores, 'OFFICE').map(core => core.id), [1])
  assert.deepEqual(filterConfigurations(cores, 'absent'), [])
  assert.deepEqual(filterConfigurations(cores, ''), cores)
})
test('removed configurations cannot remain selected after a fresh catalog response', () => {
  assert.deepEqual(availableConfigurationSelection(cores.slice(1), [1, 2, 99]), [2])
  assert.deepEqual(availableConfigurationSelection([], [1]), [])
})
