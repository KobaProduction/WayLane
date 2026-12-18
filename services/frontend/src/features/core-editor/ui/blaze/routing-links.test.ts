import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nativeRoutingChoice, nativeRoutingDestination, nativeRoutingUpdate } from './routing-links'
import type { NativeGroup, NativeInboundRoute } from '../../model/blaze/runtime-snapshots'

const groups: NativeGroup[] = [
  { name: 'reality-egress', strategy: 'selector', protocols: ['reality', 'vless'], default: 'edge-a', members: ['edge-a'], editable_policy: true, paths: [{ member: 'edge-a', hops: [['reality','vless']] }] },
  { name: 'wg-egress', strategy: 'round-robin', protocols: ['wireguard'], default: null, members: [], editable_policy: true, paths: [] },
]
const inbound: NativeInboundRoute = {
  name: 'wg-inbound', protocol: 'wireguard', mode: 'unassigned', group_name: null,
  missing_group: false, editable: true,
}

test('native route preview distinguishes unknown/unassigned from deliberate DIRECT', () => {
  assert.equal(nativeRoutingDestination(inbound, groups), 'Маршрут не указан')
  assert.equal(nativeRoutingChoice(inbound), '')
  assert.equal(nativeRoutingDestination({ ...inbound, mode: 'direct' }, groups), 'DIRECT')
  assert.equal(nativeRoutingDestination({ ...inbound, mode: 'custom', editable: false }, groups), 'Сложное правило')
  assert.equal(nativeRoutingDestination({ ...inbound, mode: 'anti-dpi-auto', editable: false }, groups), 'AUTO Anti-DPI · DIRECT')
  assert.equal(nativeRoutingChoice({ ...inbound, mode: 'anti-dpi-auto', editable: false }), '')
  assert.equal(nativeRoutingChoice({ ...inbound, mode: 'custom' }), '')
})

test('WireGuard inbound routes to existing REALITY or WireGuard groups by exact name', () => {
  const preview = { ...inbound, mode: 'group' as const, group_name: 'reality-egress' }
  assert.equal(nativeRoutingChoice(preview), 'group:reality-egress')
  assert.equal(nativeRoutingDestination(preview, groups), 'reality-egress · reality / vless')
  assert.deepEqual(nativeRoutingUpdate(3, 'group:reality-egress', groups), {
    expected_revision: 3, mode: 'group', group_name: 'reality-egress',
  })
  assert.deepEqual(nativeRoutingUpdate(3, 'group:wg-egress', groups), {
    expected_revision: 3, mode: 'group', group_name: 'wg-egress',
  })
  assert.deepEqual(nativeRoutingUpdate(3, 'direct', groups), { expected_revision: 3, mode: 'direct' })
})

test('invalid or missing group never silently falls back to DIRECT', () => {
  assert.equal(nativeRoutingUpdate(1, '', groups), null)
  assert.equal(nativeRoutingUpdate(1, 'group:unknown', groups), null)
  assert.equal(nativeRoutingUpdate(1, 'group:reality-egress ', groups), null)
  assert.equal(nativeRoutingDestination({ ...inbound, mode: 'group', group_name: 'removed', missing_group: true }, groups), 'Нет группы: removed')
})
