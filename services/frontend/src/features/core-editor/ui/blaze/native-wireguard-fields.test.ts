import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  NATIVE_AWG_31, initialNativeWgDraft, nativeWgConflict, nativeWgDraftValid, nativeWgObfuscation,
  nativeWgRequest, nativeWireGuardKey, peerRouteConflict,
} from './native-wireguard-fields'

const synthetic = (byte: number) => Buffer.alloc(32, byte).toString('base64')

test('a static network cannot disable the local automatic pool', () => {
  const draft = { ...initialNativeWgDraft('new'), name: 'vpn', manualPeer: true, peerAllowedIp: '10.77.1.0/24' }
  const server = { name: draft.name, port: 51820, bind_host: '0.0.0.0', mtu: 1408, peer_count: 1,
    addresses: [draft.tunnelAddress], has_private_key: true, amnezia: null }
  assert.equal(nativeWgConflict(draft, 'new', [])?.message, 'wgPoolConflict')
  assert.equal(peerRouteConflict(draft.peerAllowedIp, null, server, [])?.message, 'wgPoolConflict')
  assert.equal(peerRouteConflict('10.77.1.2/32', null, server, []), undefined)
  assert.equal(peerRouteConflict('10.78.1.0/24', null, server, []), undefined)
})

test('a subscription-only listener omits the entire static peer, even after switching back', () => {
  const draft = { ...initialNativeWgDraft('new'), name: 'vpn', privateKey: synthetic(4) }
  assert.equal(nativeWgDraftValid(draft, true), true)
  assert.equal(nativeWgDraftValid({ ...draft, manualPeer: true }, true), false)
  const payload = nativeWgRequest({ ...draft, peerPublicKey: synthetic(5), peerPresharedKey: synthetic(6) }, true)
  assert.equal(Object.keys(payload).some(key => key.startsWith('peer_')), false)
})

test('Native WG new form accepts exact standard X25519 key pairs and creates a single native peer', () => {
  const draft = initialNativeWgDraft('new')
  draft.name = 'wg-native'
  draft.privateKey = synthetic(17)
  draft.manualPeer = true
  draft.peerPublicKey = synthetic(25)
  assert.ok(nativeWireGuardKey(draft.privateKey))
  assert.ok(nativeWireGuardKey(draft.peerPublicKey))
  assert.ok(nativeWgDraftValid(draft, true))
  assert.deepEqual(nativeWgRequest(draft, true), {
    name: 'wg-native', bind_host: '0.0.0.0', port: 51820, mtu: 1408,
    private_key: synthetic(17), address: '10.77.0.1/16',
    peer_public_key: synthetic(25), peer_allowed_ip: '10.77.0.2/32', amnezia: null,
  })
  assert.equal(nativeWireGuardKey('REPLACE_WITH_BASE64_PRIVATE_KEY'), false)
  assert.equal(nativeWireGuardKey('not-base64'), false)
})

test('WireGuard and AmneziaWG skip used ports and overlapping networks in the same document', () => {
  const listeners = [{
    name: 'vpn', port: 51820, bind_host: '0.0.0.0', mtu: 1408, peer_count: 1, has_private_key: true,
    addresses: ['10.77.250.1/24', '10.78.0.1/15', 'fd12::1/64'], amnezia: null,
  }]
  const draft = initialNativeWgDraft('new', true, listeners)
  draft.manualPeer = true
  const conflict = (values: Partial<typeof draft>) => nativeWgConflict({ ...draft, ...values }, 'new', listeners)?.message
  assert.equal(conflict({}), undefined)
  assert.equal(conflict({ port: '51820' }), 'wgPortConflict')
  assert.equal(conflict({ tunnelAddress: '10.77.0.1/16' }), 'wgPoolConflict')
  assert.equal(conflict({ peerAllowedIp: '10.79.0.2/32' }), 'wgPoolConflict')
  assert.equal(conflict({ peerAllowedIp: '10.80.0.1/32' }), 'wgPeerConflict')
  assert.equal(draft.tunnelAddress, '10.80.0.1/16')
  assert.equal(draft.peerAllowedIp, '10.80.0.2/32')
  assert.equal(draft.port, '51821')
})

test('WG editor checks QUIC ports and routes of other servers and peers before saving', () => {
  const udp = [{ name: 'quic', port: 51820 }]
  const current = {
    name: 'vpn', port: 51821, bind_host: '0.0.0.0', mtu: 1408, peer_count: 2, has_private_key: true,
    addresses: ['10.90.0.1/16'], routes: ['10.77.0.0/16', '10.91.0.0/16'], amnezia: null,
  }
  const draft = initialNativeWgDraft('new', true, [current], udp)
  assert.equal(draft.port, '51822')
  assert.equal(draft.tunnelAddress, '10.78.0.1/16')
  assert.equal(nativeWgConflict({ ...draft, port: '51820' }, 'new', [current], udp)?.name, 'quic')
  assert.equal(peerRouteConflict('10.77.1.1/32', 0, current, [current]), undefined)
  assert.equal(peerRouteConflict('10.77.1.1/32', 1, current, [current])?.message, 'wgRouteConflict')
  assert.equal(peerRouteConflict('10.90.0.1/32', null, current, [current])?.message, 'wgPeerConflict')
})

test('Native WG new listener accepts an optional first-peer PSK without exposing it in edits', () => {
  const draft = initialNativeWgDraft('new')
  draft.name = 'wg-psk'
  draft.privateKey = synthetic(11)
  draft.manualPeer = true
  draft.peerPublicKey = synthetic(12)
  assert.ok(nativeWgDraftValid(draft, true))
  assert.ok(!('peer_pre_shared_key' in nativeWgRequest(draft, true)))
  draft.peerPresharedKey = synthetic(13)
  assert.ok(nativeWgDraftValid(draft, true))
  assert.equal((nativeWgRequest(draft, true) as Record<string, unknown>).peer_pre_shared_key, synthetic(13))
  draft.peerPresharedKey = 'invalid'
  assert.equal(nativeWgDraftValid(draft, true), false)
  const existing = initialNativeWgDraft({ name: 'wg-psk', bind_host: '127.0.0.1', port: 51820,
    mtu: 1408, peer_count: 2, has_private_key: true, amnezia: null })
  assert.equal(existing.peerPresharedKey, '')
  assert.ok(!('peer_pre_shared_key' in nativeWgRequest(existing, false)))
})

test('Native AWG 3.1 obfuscation parameters are explicit, bounded and distinct', () => {
  const draft = initialNativeWgDraft('new', true)
  draft.name = 'awg-native'
  draft.privateKey = synthetic(1)
  draft.manualPeer = true
  draft.peerPublicKey = synthetic(2)
  assert.ok(nativeWgDraftValid(draft, true))
  assert.deepEqual(nativeWgObfuscation(draft), NATIVE_AWG_31)
  assert.deepEqual(nativeWgRequest(draft, true).amnezia, NATIVE_AWG_31)
  assert.equal(nativeWgRequest(initialNativeWgDraft('new'), true).amnezia, null)
  draft.amnezia.h4 = draft.amnezia.h1
  assert.equal(nativeWgDraftValid(draft, true), false)
  draft.amnezia.h4 = '4294967296'
  assert.equal(nativeWgObfuscation(draft), undefined)
  draft.amnezia.h4 = String(NATIVE_AWG_31.h4)
  draft.awg = false
  assert.equal(nativeWgObfuscation(draft), null)
})

test('Native WG edit cannot hydrate or send existing private key or peers', () => {
  const existing = {
    name: 'wg-existing', bind_host: '127.0.0.1', port: 51821, mtu: 1440,
    peer_count: 7, has_private_key: true, amnezia: NATIVE_AWG_31,
  }
  const draft = initialNativeWgDraft(existing)
  assert.equal(draft.privateKey, '')
  assert.equal(draft.peerPublicKey, '')
  assert.equal(draft.tunnelAddress, '')
  assert.equal(draft.peerAllowedIp, '')
  assert.equal(nativeWgDraftValid(draft, false), true)
  assert.deepEqual(nativeWgRequest(draft, false), {
    bind_host: '127.0.0.1', port: 51821, mtu: 1440, amnezia: NATIVE_AWG_31,
  })
  for (const bad of [
    { ...draft, port: '443' }, { ...draft, port: '1408.1' },
    { ...draft, bindHost: 'proxy.example.org' }, { ...draft, mtu: '0' },
    { ...draft, name: 'waylane-owned' },
  ]) assert.equal(nativeWgDraftValid(bad, false), false)
})

test('Native WG visual form rejects uncanonical, invalid and host-address peer allowed CIDRs', () => {
  const base = initialNativeWgDraft('new')
  base.name = 'wg-testing'
  base.privateKey = synthetic(3)
  base.manualPeer = true
  base.peerPublicKey = synthetic(4)
  for (const invalid of ['10.0.0.300/24', '10.77.0.2/24', '10.77.0.2/33',
                         '10.77.0.02/32', '10.77.0.2', '2001:db8::1/128']) {
    assert.equal(nativeWgDraftValid({ ...base, peerAllowedIp: invalid }, true), false, invalid)
  }
  for (const invalid of ['10.0.0.300/24','10.77.0.01/24','not-an-ip','10.77.0.1/33']) {
    assert.equal(nativeWgDraftValid({ ...base, tunnelAddress: invalid }, true), false, invalid)
  }
  assert.ok(nativeWgDraftValid({ ...base, peerAllowedIp: '10.77.0.0/24' }, true))
  assert.ok(nativeWgDraftValid({ ...base, peerAllowedIp: '0.0.0.0/0' }, true))
})
