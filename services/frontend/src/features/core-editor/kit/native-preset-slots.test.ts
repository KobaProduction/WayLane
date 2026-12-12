import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  matchNativePresetTarget, matchNativePresetSlot, slotSupportsPlacement,
  protectedNativeJsonOutline, type NativePresetTarget,
} from './native-preset-slots'

const targets: NativePresetTarget[] = [
  { index: 0, name: 'proxy-listener', kind: 'listener', slots: [
    { pointer: '/0/protocol/password', field: 'proxy.password', shape: 'string', path_name: null, hop_index: null },
  ] },
  { index: 2, name: 'vpn-egress', kind: 'egress', slots: [
    { pointer: '/2/client_chains/0/chain/1/protocol/private_key', field: 'wg.private_key', shape: 'string', path_name: 'edge', hop_index: 1 },
    { pointer: '/2/client_chains/0/chain/1/protocol/mtu', field: 'wg.mtu', shape: 'number', path_name: 'edge', hop_index: 1 },
    { pointer: '/2/client_chains/0/chain/1/protocol/amnezia', field: 'wg.amnezia', shape: 'object', path_name: 'edge', hop_index: 1 },
  ] },
]

test('Native preset slots resolve backend-owned positions and types, not client-constructed secret pointers', () => {
  const target = matchNativePresetTarget(targets, { name: 'vpn-egress', kind: 'egress' })!
  const slot = matchNativePresetSlot(target, {
    name: 'vpn-egress', kind: 'egress', pathName: 'edge', hopIndex: 1, field: 'wg.private_key',
  })!
  assert.equal(slot.pointer, '/2/client_chains/0/chain/1/protocol/private_key')
  assert.equal(slot.shape, 'string')
  assert.equal(matchNativePresetSlot(target, { name: 'vpn-egress', kind: 'egress',
    pathName: 'other', hopIndex: 1, field: 'wg.private_key' }), undefined)
  assert.equal(matchNativePresetTarget(targets, { name: 'vpn-egress', kind: 'listener' }), undefined)
  const inbound = matchNativePresetTarget(targets, { name: 'proxy-listener', kind: 'listener' })!
  assert.equal(matchNativePresetSlot(inbound, { name: 'proxy-listener', kind: 'listener',
    legacyFieldPath: '/protocol/password' })?.pointer, '/0/protocol/password')
  assert.equal(slotSupportsPlacement(slot, 'merge'), false)
  assert.equal(slotSupportsPlacement(target.slots![2], 'merge'), true)
  assert.equal(slotSupportsPlacement(target.slots![1], 'concat'), false)
  assert.equal(slotSupportsPlacement(slot, 'replace'), true)
})

test('Redacted JSON structure never includes native endpoints, PSKs or secret-bearing values', () => {
  const outline = protectedNativeJsonOutline(targets, 5, [{
    insertion_mode: 'replace', target_pointer: '/2/client_chains/0/chain/1/protocol/private_key',
    name: 'Shared tunnel key',
  }])
  const json = JSON.stringify(outline)
  assert.ok(json.includes('Shared tunnel key'))
  assert.ok(json.includes('[protected]'))
  assert.ok(!json.includes('vpn.example.org:51820'))
  assert.ok(!json.includes('synthetic-secret'))
  assert.equal(outline.revision, 5)
  assert.equal(outline.entries[1].protected_fields[0].preset, 'Shared tunnel key')
  assert.equal(outline.entries[0].protected_fields[0].preset, null)
  assert.deepEqual(protectedNativeJsonOutline([{ index: 3, name: 'plain', kind: 'pem' }], 1, []).entries[0].protected_fields, [])
})

test('Native advanced editor uses a separately guarded, write-only JSON endpoint', () => {
  const source = readFileSync(
    'src/features/core-editor/components/blaze/blazecore-native-templates-section.tsx', 'utf8') as string
  assert.ok(source.includes("mode === 'edit'"))
  assert.ok(source.includes('/protected-json'))
  assert.ok(source.includes('expected_revision: protectedSnapshot.revision'))
  assert.ok(source.includes('mode === \'edit\' ? protectedDraft'))
  assert.ok(source.includes('nativeProtectedConfirmTitle'))
  assert.ok(!source.includes('encrypted_native_config'))
})
