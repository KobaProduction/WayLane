import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { NativeGroup, NativeRoutingGraph } from '../model/blaze/runtime-snapshots'
import { describePath, pathRemoval, pathRemovalBlockers, pathRowId } from './route-paths'
import { canInsertInto, groupControls, hopLabel, egressLabels, egressRows, isProfiledDirect, routingTargets, singleTunnel } from './egress-sections'

function group(name: string, extra: Partial<NativeGroup> = {}): NativeGroup {
  return { name, strategy: 'round-robin', members: [], paths: [], protocols: [], editable_policy: false, default: null, ...extra }
}

const graph: NativeRoutingGraph = {
  id: 'editor', revision: 1, inbounds: [],
  groups: [group('proxy'), group('pool'), group('multi', { members: ['a', 'b'] }),
    group('inline', { paths: [{ member: 'p', hops: [['socks'], ['vmess']] }] })],
  paths: [
    { section: 'groups', name: 'pool', members: ['proxy'], used_by: [], editable: true },
    { section: 'chains', name: 'via', members: ['proxy', 'direct'], used_by: [], editable: true },
    { section: 'probes', name: 'health', used_by: [], editable: true },
  ],
}

test('Ordered chain labels distinguish AmneziaWG and WireGuard and only standalone hops open directly', () => {
  assert.equal(hopLabel({ member: 'via', hops: [['ws', 'tls']] }, 0), 'WS / TLS')
  const awg = { version: '3.1' as const, s1: 12, s2: 24, h1: 5, h2: 6, h3: 7, h4: 8 }
  const path = { member: 'primary', hops: [['wireguard']], amnezia: { 0: awg } }
  const item = group('vpn', { editable_policy: true, paths: [path] })
  assert.deepEqual(egressLabels(item), ['AmneziaWG 3.1'])
  assert.deepEqual(singleTunnel(item)?.amnezia, awg)
  path.hops.push(['reality', 'vless'], ['wireguard'])
  assert.deepEqual(egressLabels(item), ['AmneziaWG 3.1 → VLESS · REALITY → WireGuard'])
  assert.equal(singleTunnel(item), undefined)
})

test('Named groups do not duplicate outbound rows, and routing retains every destination once', () => {
  assert.deepEqual(egressRows(graph, 'outbounds').map(g => g.name), ['proxy', 'direct'])
  assert.deepEqual(egressRows(graph, 'balancers').map(g => g.name), ['multi'])
  assert.deepEqual(egressRows(graph, 'chains').map(g => g.name), ['inline'])
  assert.deepEqual(routingTargets(graph).groups.map(g => g.name), ['proxy', 'pool', 'multi', 'inline', 'via'])
  assert.equal(graph.groups.length, 4)
})

test('The built-in exit appears once and distinct profiled Direct entries remain individually addressable', () => {
  const groups = Array.from({ length: 500 }, (_, i) => group('direct-' + i, { strategy: 'anti-dpi Direct' }))
  for (const existing of [[], [group('direct')]]) {
    assert.deepEqual(egressRows({ ...graph, groups: existing }, 'outbounds').map(row => row.name), ['direct'])
  }
  assert.deepEqual(egressRows({ ...graph, groups }, 'outbounds').filter(isProfiledDirect), groups)
})

test('combined path lists distinguish identical names in different source sections', () => {
  const inline = group('edge', { members: ['a', 'b'] })
  const chain = { name: 'edge', section: 'chains' as const, members: ['a', 'b'], used_by: ['pool'], editable: true }
  assert.notEqual(pathRowId(inline), pathRowId(chain))
  assert.deepEqual(describePath(chain, 'probe').usedBy, ['pool'])
  assert.deepEqual(pathRemoval(chain), { operation: 'path_remove', section: 'chains', name: 'edge', create: false })
  assert.deepEqual(pathRemoval(inline), { operation: 'native_entry_remove', kind: 'group', name: 'edge' })
})

test('A group reduced to one hop can be reopened in Outbounds and expanded again within limits', () => {
  const path = { member: 'entry', hops: [['wireguard'], ['reality', 'vless']] }
  const pool = group('vpn', { editable_policy: true, paths: [path, { ...path, member: 'backup' }] })
  const limits = { protocols: ['wireguard'], max_group_paths: 2 }
  assert.equal(groupControls(pool, true, limits).addPath, false)
  const reduced = { ...pool, paths: [{ ...path, hops: path.hops.slice(0, 1) }] }
  const [reopened] = egressRows({ ...graph, groups: [reduced] }, 'outbounds')
  assert.deepEqual(groupControls(reopened, true, limits), { edit: true, extend: true, addPath: true })
  assert.equal(canInsertInto(reopened.paths[0], 2), true)
  assert.equal(canInsertInto(path, 2), false)
  assert.equal(groupControls(reopened, false, limits).extend, false)
  assert.equal(groupControls(reopened, true, null).addPath, false)
})

test('Selection works for named paths alone and respects both named and inline blockers', () => {
  const locked = group('locked')
  const blocked = (item: NativeGroup) => item === locked ? ['linked'] : []
  const [named, chain, probe] = graph.paths!
  const available = (rows: Parameters<typeof pathRemovalBlockers>[0][]) =>
    rows.filter(row => !pathRemovalBlockers(row, blocked, 'readonly').length)
  assert.deepEqual(available([named, chain, probe]), [named, chain, probe])
  const used = { ...chain, used_by: ['pool'] }
  assert.deepEqual(available([locked, used, probe]), [probe])
  assert.deepEqual(available([locked, used, { ...probe, editable: false }]), [])
})
