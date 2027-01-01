import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blazePresetQuery, blazeSectionQuery, inboundPresetPath } from './blaze-route-query'

test('proxy account preset opens the selected credential without accepting arbitrary fields', () => {
  const field = '/protocol/users/1/password'
  const query = blazePresetQuery(new URLSearchParams(), { kind: 'inbound-secret', target: 'office', field })
  assert.equal(inboundPresetPath(query.get('presetField')), field)
  assert.equal(inboundPresetPath('/protocol/users/1'), null)
  assert.equal(inboundPresetPath('/protocol/users/-1/password'), null)
})

test('native preset selection preserves the engine but discards a previous intent', () => {
  const existing = new URLSearchParams('engine=blazecore&tab=advanced&template=reality&presetPeer=7&custom=yes')
  const query = blazePresetQuery(existing, { kind: 'egress-hop', target: 'Group', path: 'Backup', hop: 1, slot: 'reality.public_key' })
  assert.deepEqual(Object.fromEntries(query), { engine: 'blazecore', tab: 'presets', custom: 'yes',
    presetTarget: 'Group', presetKind: 'egress', presetPath: 'Backup', presetHop: '1', presetSlot: 'reality.public_key' })
  assert.equal(existing.get('presetPeer'), '7')
  assert.deepEqual(Object.fromEntries(blazeSectionQuery(query, 'inbounds')), { engine: 'blazecore', custom: 'yes' })
})

test('inbound peer and TLS shortcuts do not reuse an egress hop', () => {
  const existing = new URLSearchParams('presetPath=old&presetHop=1')
  const peer = blazePresetQuery(existing, { kind: 'listener-peer', target: 'wg', peer: 0, slot: 'wg.peer_public_key' })
  const tls = blazePresetQuery(peer, { kind: 'listener-tls', target: 'tls' })
  assert.equal(peer.get('presetPeer'), '0')
  assert.equal(tls.get('presetPeer'), null)
  assert.equal(tls.get('presetSlot'), 'tls.certificate_pair')
})
