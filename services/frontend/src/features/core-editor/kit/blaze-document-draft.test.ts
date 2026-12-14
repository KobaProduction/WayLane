import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EMPTY_BLAZE_DOCUMENT_CHANGES, blazeEditorDocumentPayload, hasBlazeDocumentChanges,
  stageBlazeEntry, stageBlazeGroup, stageBlazeInbound, stageBlazeRoute,
} from './blaze-document-draft'

test('native routing and policy changes share one document draft and collapse when reverted', () => {
  const routed = stageBlazeRoute(EMPTY_BLAZE_DOCUMENT_CHANGES,
    { name: 'vpn', mode: 'group', group_name: 'egress' }, 'direct')
  const grouped = stageBlazeGroup(routed,
    { name: 'egress', strategy: 'selector', default: 'first' },
    { strategy: 'round-robin', default: null })
  assert.equal(hasBlazeDocumentChanges(grouped), true)
  assert.deepEqual(blazeEditorDocumentPayload(5, 'Native core', grouped, null), {
    expected_revision: 5, name: 'Native core', inbound_changes: [], entry_changes: [],
    routing_links: [{ name: 'vpn', mode: 'group', group_name: 'egress' }],
    group_policies: [{ name: 'egress', strategy: 'selector', default: 'first' }],
  })
  const revertedRoute = stageBlazeRoute(grouped,
    { name: 'vpn', mode: 'direct', group_name: null }, 'direct')
  const revertedGroup = stageBlazeGroup(revertedRoute,
    { name: 'egress', strategy: 'round-robin', default: null },
    { strategy: 'round-robin', default: null })
  assert.equal(hasBlazeDocumentChanges(revertedGroup), false)
  assert.equal(Object.keys(grouped.routing).length, 1, 'source draft must not be mutated')
})

test('native names that resemble object internals cannot corrupt the staged operation table', () => {
  const routed = stageBlazeRoute(EMPTY_BLAZE_DOCUMENT_CHANGES,
    { name: '__proto__', mode: 'direct', group_name: null }, '')
  const grouped = stageBlazeGroup(routed,
    { name: 'constructor', strategy: 'selector', default: 'edge' },
    { strategy: 'round-robin', default: null })
  assert.equal(Object.keys(grouped.routing).length, 1)
  assert.equal(Object.keys(grouped.groups).length, 1)
  assert.equal(blazeEditorDocumentPayload(2, null, grouped, null).routing_links[0].name, '__proto__')
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'name'), false)
})

test('typed inbound adapters stage into the same revision-fenced document payload', () => {
  const localProxy = {
    operation: 'local_proxy_update' as const, name: 'local-socks', port: 31101,
    username: 'operator-user', password: 'operator-password',
  }
  const xhttp = {
    operation: 'xhttp_create' as const, name: 'private-xhttp',
    bind_host: '127.0.0.1', port: 31102, path: '/private-up',
  }
  const staged = stageBlazeInbound(EMPTY_BLAZE_DOCUMENT_CHANGES, localProxy)
  const combined = stageBlazeInbound(staged, xhttp)
  assert.equal(hasBlazeDocumentChanges(combined), true)
  assert.deepEqual(blazeEditorDocumentPayload(8, null, combined, null), {
    expected_revision: 8, inbound_changes: [localProxy, xhttp], entry_changes: [],
    routing_links: [], group_policies: [],
  })
  assert.equal(EMPTY_BLAZE_DOCUMENT_CHANGES.inbounds.length, 0)
})

test('WireGuard peer changes and native entry removal share the same ordered document payload', () => {
  const peerCreate = {
    operation: 'wireguard_peer_create' as const, name: 'wg-in', public_key: 'A'.repeat(44),
    allowed_ip: '10.77.0.3/32', pre_shared_key: 'B'.repeat(44),
  }
  const peerRemove = { operation: 'wireguard_peer_remove' as const, name: 'wg-in', index: 1 }
  const removeGroup = { operation: 'native_entry_remove' as const, kind: 'group' as const, name: 'vpn-egress' }
  const peers = stageBlazeInbound(EMPTY_BLAZE_DOCUMENT_CHANGES, peerCreate)
  const removedPeer = stageBlazeInbound(peers, peerRemove)
  const combined = stageBlazeEntry(removedPeer, removeGroup)
  assert.equal(hasBlazeDocumentChanges(combined), true)
  assert.deepEqual(blazeEditorDocumentPayload(11, null, combined, null), {
    expected_revision: 11, inbound_changes: [peerCreate, peerRemove],
    entry_changes: [removeGroup], routing_links: [], group_policies: [],
  })
  assert.equal(EMPTY_BLAZE_DOCUMENT_CHANGES.inbounds.length, 0)
  assert.equal(EMPTY_BLAZE_DOCUMENT_CHANGES.entries.length, 0)
})

test('protected JSON and route changes are sent through one versioned Save', () => {
  const native = [{ name: 'listener', protocol: { password: 'write-only replacement' } }]
  const payload = blazeEditorDocumentPayload(3, null, EMPTY_BLAZE_DOCUMENT_CHANGES, native)
  assert.deepEqual(payload, {
    expected_revision: 3, protected_entries: native, inbound_changes: [], entry_changes: [], routing_links: [], group_policies: [],
  })
  assert.equal('name' in payload, false)
})
