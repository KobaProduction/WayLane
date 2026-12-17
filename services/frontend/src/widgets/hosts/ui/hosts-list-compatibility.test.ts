import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BaseHost } from '@/shared/api/generated'

import { filterHostsForDisplay, hostDisplayStatus, sortHostsForDisplay } from './host-list-display'
import { duplicateHostPayload } from './use-host-list-editor'
import { hostDropPriorities } from './use-host-reorder'

function host(id: number, patch: Partial<BaseHost> = {}): BaseHost {
  return { id, remark: 'host-' + id, priority: id, ...patch } as BaseHost
}

test('host search checks address, HTTP host, SNI, port and filters outside the description', () => {
  const values = [
    host(1, { address: ['ALPHA.example'], inbound_tag: 'external', security: 'tls', is_disabled: false }),
    host(2, { sni: ['ALPHA.example'], inbound_tag: 'internal', security: 'tls', is_disabled: true }),
    host(3, { host: ['ALPHA.example'], inbound_tag: 'external', security: 'none', is_disabled: false }),
    host(4, { port: 443, inbound_tag: 'external', security: 'tls', is_disabled: false }),
  ]
  assert.deepEqual(filterHostsForDisplay(values, { search: ' alpha ', inbound_tags: ['external'], is_disabled: false }).map(row => row.id), [1, 3])
  assert.deepEqual(filterHostsForDisplay(values, { search: '443', security: 'tls' }).map(row => row.id), [4])
  assert.deepEqual(filterHostsForDisplay(values, { search: 'alpha', is_disabled: true }).map(row => row.id), [2])
})

test('drag priorities preserve the raw permutation and embedded transport while display sorts ties by ID', () => {
  const transport = { path: '/synthetic' } as BaseHost['transport_settings']
  const rows = [host(3, { priority: 2, transport_settings: transport }), host(1, { priority: 2 }), host(2, { priority: 1 })]
  assert.deepEqual(sortHostsForDisplay(rows).map(row => row.id), [2, 1, 3])
  const dropped = hostDropPriorities(rows, 3, 2)
  assert.deepEqual(dropped?.map(row => [row.id, row.priority]), [[1, 0], [2, 1], [3, 2]])
  assert.equal(dropped?.[2].transport_settings, transport)
  assert.deepEqual(rows.map(row => row.id), [3, 1, 2])
  assert.equal(hostDropPriorities(rows, 3, 99), undefined)
  assert.equal(hostDropPriorities(rows, 3, 3), undefined)
  assert.equal(hostDropPriorities(rows, 3), undefined)
})

test('a host duplicate retains route settings and receives a new priority without including its old ID', () => {
  const original = host(5, { remark: 'Example', priority: 3, address: ['dns.example'], fingerprint: '', alpn: [], is_disabled: true })
  const copy = duplicateHostPayload(original, [original, host(9, { priority: 14 })])
  assert.equal(copy.remark, 'Example (copy)')
  assert.deepEqual(copy.address, ['dns.example'])
  assert.equal(copy.priority, 15)
  assert.equal(copy.is_disabled, true)
  assert.equal(copy.fingerprint, undefined)
  assert.equal(copy.alpn, undefined)
  assert.equal('id' in copy, false)
})

test('sorting is disabled for filtered rows and read-only users without conflating loading and no results', () => {
  const rows = [host(1)]
  const props = { hosts: rows, sortedHosts: rows, filteredHosts: [], canUpdate: true, isUpdatingPriorities: false, isRefreshing: false }
  assert.deepEqual(hostDisplayStatus({ ...props, filters: { is_disabled: false } }), {
    isSortingDisabled: true, isCurrentlyLoading: false, isEmpty: false, isSearchEmpty: true,
  })
  assert.equal(hostDisplayStatus({ ...props, filteredHosts: rows, canUpdate: false, filters: {} }).isSortingDisabled, true)
  assert.equal(hostDisplayStatus({ ...props, hosts: undefined, sortedHosts: [], filters: {} }).isCurrentlyLoading, true)
})
