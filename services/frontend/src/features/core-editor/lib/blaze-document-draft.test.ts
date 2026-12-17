import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EMPTY_BLAZE_DOCUMENT_CHANGES, blazeEditorDocumentPayload, hasBlazeDocumentChanges,
  stageBlazeAntiDpi, stageBlazeEgress, stageBlazeEntry, stageBlazeGroup, stageBlazeInbound,
  stageBlazePresetBinding, stageBlazeRoute,
} from './blaze-document-draft'

test('native routing and policy changes share one document draft and collapse when reverted', () => {
  const routed = stageBlazeRoute(EMPTY_BLAZE_DOCUMENT_CHANGES,
    { name: 'vpn', mode: 'group', group_name: 'egress' }, 'direct')
  const grouped = stageBlazeGroup(routed,
    { name: 'egress', strategy: 'selector', default: 'first' },
    { strategy: 'round-robin', default: null })
  assert.equal(hasBlazeDocumentChanges(grouped), true)
  assert.deepEqual(blazeEditorDocumentPayload(5, 'Native core', grouped, null), {
    expected_revision: 5, name: 'Native core', inbound_changes: [], egress_changes: [], anti_dpi_changes: [], preset_binding_changes: [], entry_changes: [],
    routing_links: [{ name: 'vpn', mode: 'group', group_name: 'egress' }],
    group_policies: [{ name: 'egress', strategy: 'selector', default: 'first' }], dns_changes: [], rule_changes: [],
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
    expected_revision: 8, inbound_changes: [localProxy, xhttp], egress_changes: [], anti_dpi_changes: [], preset_binding_changes: [], entry_changes: [],
    routing_links: [], group_policies: [], dns_changes: [], rule_changes: [],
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
    egress_changes: [], anti_dpi_changes: [], preset_binding_changes: [], entry_changes: [removeGroup], routing_links: [], group_policies: [], dns_changes: [], rule_changes: [],
  })
  assert.equal(EMPTY_BLAZE_DOCUMENT_CHANGES.inbounds.length, 0)
  assert.equal(EMPTY_BLAZE_DOCUMENT_CHANGES.entries.length, 0)
})

test('egress groups, paths and ordered hop edits join the same document Draft', () => {
  const wg = {
    protocol: 'wireguard' as const, endpoint: 'vpn.example.org:51820',
    private_key: 'A'.repeat(44), peer_public_key: 'B'.repeat(44),
    address: '10.77.0.2/32', allowed_ip: '0.0.0.0/0', mtu: 1408, keepalive: 25, amnezia: null,
  }
  const create = { operation: 'egress_group_create' as const, name: 'vpn-egress', path_name: 'edge-a', hops: [wg] }
  const insert = {
    operation: 'egress_hop_insert' as const, group_name: 'vpn-egress', path_name: 'edge-a',
    position: 0, hop: { ...wg, endpoint: 'next.example.org:51820' },
  }
  const patch = {
    operation: 'egress_hop_patch' as const, group_name: 'vpn-egress', path_name: 'edge-a',
    hop_index: 0, changes: { endpoint: 'updated.example.org:51820', mtu: 1280 },
  }
  const remove = {
    operation: 'egress_hop_remove' as const, group_name: 'vpn-egress', path_name: 'edge-a', hop_index: 1,
  }
  const staged = stageBlazeEgress(EMPTY_BLAZE_DOCUMENT_CHANGES, create)
  const combined = stageBlazeEgress(stageBlazeEgress(stageBlazeEgress(staged, insert), patch), remove)
  assert.equal(hasBlazeDocumentChanges(combined), true)
  assert.deepEqual(blazeEditorDocumentPayload(12, null, combined, null), {
    expected_revision: 12, inbound_changes: [],
    egress_changes: [create, insert, patch, remove], anti_dpi_changes: [], preset_binding_changes: [], entry_changes: [],
    routing_links: [], group_policies: [], dns_changes: [], rule_changes: [],
  })
  assert.equal(EMPTY_BLAZE_DOCUMENT_CHANGES.egress.length, 0)
  assert.equal(combined.egress.length, 4)
})

test('Anti-DPI profile, Direct binding and automatic rules stage in the shared document', () => {
  const createProfile = {
    operation: 'anti_dpi_profile_create' as const, name: 'tls-small',
    strategy: 'tls_record_split', options: { record_split_offsets: [4, 12] },
  }
  const direct = {
    operation: 'anti_dpi_direct_create' as const, name: 'direct-anti',
    binding: { tcp: 'tls-small', udp: 'quic-repeat' },
  }
  const automatic = {
    operation: 'anti_dpi_automatic_set' as const, inbound: 'socks-a',
    target: 'https://owned.example/health', profiles: ['tls-small'], transport: 'https' as const,
  }
  const staged = stageBlazeAntiDpi(EMPTY_BLAZE_DOCUMENT_CHANGES, createProfile)
  const combined = stageBlazeAntiDpi(stageBlazeAntiDpi(staged, direct), automatic)
  assert.equal(hasBlazeDocumentChanges(combined), true)
  assert.deepEqual(blazeEditorDocumentPayload(13, null, combined, null), {
    expected_revision: 13, inbound_changes: [], egress_changes: [],
    anti_dpi_changes: [createProfile, direct, automatic], preset_binding_changes: [], entry_changes: [],
    routing_links: [], group_policies: [], dns_changes: [], rule_changes: [],
  })
  assert.equal(EMPTY_BLAZE_DOCUMENT_CHANGES.antiDpi.length, 0)
})

test('preset Attach/Detach remain typed changes until the one document Save', () => {
  const attach = {
    operation: 'preset_binding_attach' as const, block_id: 'a-block-id',
    expected_block_revision: 3, pin: true, insertion_mode: 'replace' as const,
    target_pointer: '/0/protocol/password',
  }
  const detach = { operation: 'preset_binding_detach' as const, block_id: 'another-block-id' }
  const staged = stageBlazePresetBinding(EMPTY_BLAZE_DOCUMENT_CHANGES, detach)
  const combined = stageBlazePresetBinding(staged, attach)
  assert.equal(hasBlazeDocumentChanges(combined), true)
  assert.deepEqual(blazeEditorDocumentPayload(5, null, combined, null).preset_binding_changes, [detach, attach])
  assert.equal(EMPTY_BLAZE_DOCUMENT_CHANGES.presetBindings.length, 0)
})

test('protected JSON and route changes are sent through one versioned Save', () => {
  const native = { version: 1, inbounds: { listener: { protocol: { password: 'write-only replacement' } } } }
  const payload = blazeEditorDocumentPayload(3, null, EMPTY_BLAZE_DOCUMENT_CHANGES, native)
  assert.deepEqual(payload, {
    expected_revision: 3, protected_document: native, inbound_changes: [], egress_changes: [], anti_dpi_changes: [], preset_binding_changes: [], entry_changes: [], routing_links: [], group_policies: [], dns_changes: [], rule_changes: [],
  })
  assert.equal('name' in payload, false)
})
