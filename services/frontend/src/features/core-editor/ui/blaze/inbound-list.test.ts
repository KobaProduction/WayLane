import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nativeInboundRows, nativeInboundSnapshotFromProtectedDocument } from '../../lib/blaze-inbound-projection'

test('guarded JSON changes immediately re-project into the visual Inbounds snapshot', () => {
  const marker = { $waylane_protected: 'opaque' }
  const base = {
    revision: 7,
    proxies: [{ name: 'proxy', kind: 'socks' as const, address: '127.0.0.1:31001', has_credentials: true }],
    xhttp: [{ name: 'xhttp', bind_host: '127.0.0.1', port: 32001, path: '/old', has_private_decryption: true }],
    wireguard: [{ name: 'wg', bind_host: '0.0.0.0', port: 51820, mtu: 1408,
      peer_count: 1, has_private_key: true, amnezia: null }],
    wireguard_peers: [{ revision: 7, name: 'wg', peer_count: 1, editable: true, peers: [
      { index: 0, allowed_ip: '10.77.0.2/32', has_pre_shared_key: true, preset_fields: ['wg.peer_public_key' as const] },
    ] }],
    reality: [{ name: 'reality', bind_host: '0.0.0.0', port: 29443, target_count: 1, has_private_key: true }],
    tls: [],
  }
  const document = { version: 1, inbounds: {
    'proxy': { address: '127.0.0.1:31101',
      protocol: { type: 'socks', username: marker, password: marker } },
    'xhttp': { address: marker, protocol: { type: 'xhttp', path: '/next' } },
    'wg': { address: marker,
      protocol: { type: 'wireguard', private_key: marker, mtu: 1420, peers: [
        { allowed_ips: [marker], pre_shared_key: marker },
        { allowed_ips: ['10.77.0.3/32'], pre_shared_key: 'new-private-psk' },
      ] } },
    'reality': { address: marker,
      protocol: { type: 'tls', reality_targets: [{ target_index: 0, fields: { private_key: marker } }] } },
    'new-proxy': { address: '127.0.0.1:31200',
      protocol: { type: 'mixed', username: 'new-user', password: 'new-password' } },
  } }
  assert.equal(nativeInboundSnapshotFromProtectedDocument(Object.values(document.inbounds), base), base)
  const result = nativeInboundSnapshotFromProtectedDocument(document, base)
  assert.equal(result.revision, 7)
  assert.equal(result.proxies.find(item => item.name === 'proxy')?.address, '127.0.0.1:31101')
  assert.equal(result.proxies.find(item => item.name === 'proxy')?.has_credentials, true)
  assert.equal(result.xhttp[0].path, '/next')
  assert.equal(result.xhttp[0].port, 32001, 'an unchanged protected address uses the safe source projection')
  assert.equal(result.wireguard[0].mtu, 1420)
  assert.equal(result.wireguard[0].peer_count, 2)
  assert.equal(result.wireguard[0].has_private_key, true)
  assert.deepEqual(result.wireguard_peers[0].peers.map(peer => peer.allowed_ip),
    ['10.77.0.2/32', '10.77.0.3/32'])
  assert.deepEqual(result.wireguard_peers[0].peers.map(peer => peer.has_pre_shared_key), [true, true])
  assert.deepEqual(result.wireguard_peers[0].peers[0].preset_fields, ['wg.peer_public_key'])
  assert.equal(JSON.stringify(result).includes('new-private-psk'), false)
  assert.equal(result.reality[0].target_count, 1)
  assert.equal(result.proxies.find(item => item.name === 'new-proxy')?.has_credentials, true)
  assert.equal(JSON.stringify(result).includes('new-password'), false)
  assert.equal(result.tls, base.tls)
})

test('all saved native listeners appear in one shared list without leaking credential material', () => {
  const rows = nativeInboundRows(
    [{ name: 'local-mixed', kind: 'mixed', address: '127.0.0.1:31001', has_credentials: true }],
    [{ name: 'managed-xhttp', bind_host: '10.20.30.40', port: 32001, path: '/private-up', has_private_decryption: true }],
    ['managed-xhttp', 'reality-peer', 'local-mixed'],
  )
  assert.deepEqual(rows.map(row => row.name), ['local-mixed', 'managed-xhttp', 'reality-peer'])
  assert.deepEqual(rows.map(row => row.kind), ['local', 'xhttp', 'other'])
  assert.deepEqual(rows.map(row => row.editable), [true, true, false])
  assert.equal(rows[1].address, '10.20.30.40:32001')
  assert.equal(rows[0].detail, 'Авторизация настроена')
  assert.equal(rows[2].address, '—')
  assert.equal(JSON.stringify(rows).includes('private-key'), false)
})

test('preserve unknown entries from native document summary even when no editable protocols exist', () => {
  const rows = nativeInboundRows([], [], ['wireguard-peer', 'reality-server'])
  assert.equal(rows.length, 2)
  assert.equal(rows.every(row => !row.editable), true)
})


test('native WireGuard and AmneziaWG become editable native shared inbound rows without exposing keys', () => {
  const rows = nativeInboundRows([], [], ['wg-peer', 'awg-peer', 'unmanaged'], [
    { name: 'wg-peer', bind_host: '0.0.0.0', port: 51821, mtu: 1408,
      peer_count: 2, has_private_key: true, amnezia: null },
    { name: 'awg-peer', bind_host: '127.0.0.1', port: 51822, mtu: 1412,
      peer_count: 1, has_private_key: true, amnezia: {
        version: '3.1', s1: 12, s2: 24, h1: 101, h2: 201, h3: 301, h4: 401,
      } },
  ])
  assert.deepEqual(rows.map(row => row.name), ['awg-peer','unmanaged','wg-peer'])
  assert.deepEqual(rows.map(row => row.kind), ['wg','other','wg'])
  assert.deepEqual(rows.map(row => row.editable), [true,false,true])
  assert.ok(rows[0].protocol.includes('AmneziaWG'))
  assert.equal(JSON.stringify(rows).includes('private_key'), false)
})


test('native REALITY/VLESS is a native editable inbound row while SNI and keys remain concealed', () => {
  const rows = nativeInboundRows([], [], ['reality-entry'], [], [
    { name: 'reality-entry', bind_host: '0.0.0.0', port: 29443, target_count: 2, has_private_key: true },
  ])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'reality')
  assert.equal(rows[0].protocol, 'REALITY / VLESS')
  assert.equal(rows[0].editable, true)
  assert.equal(rows[0].address, '0.0.0.0:29443')
  assert.ok(rows[0].detail.includes('2'))
  assert.ok(!JSON.stringify(rows).includes('short_id'))
  assert.ok(!JSON.stringify(rows).includes('sni_hostname'))
})

test('Native inbound formatting adapts detail strings without changing protected row projections', () => {
  const labels = (key: string, values?: Record<string, number>) => `${key}:${values?.count ?? 0}`
  const rows = nativeInboundRows([], [], ['legacy-native'], [
    { name: 'wg', bind_host: '127.0.0.1', port: 51821, mtu: 1408,
      peer_count: 7, has_private_key: true, amnezia: null },
  ], [], labels)
  assert.ok(rows.find(item => item.name === 'wg')?.detail.includes('inboundPeerCount:7'))
  assert.ok(rows.find(item => item.name === 'wg')?.detail.includes('inboundProtectedKey:0'))
  assert.ok(rows.find(item => item.name === 'legacy-native')?.protocol.includes('inboundOtherProtocol'))
  assert.equal(JSON.stringify(rows).includes('private_key'), false)
})

test('Native TLS listener rows show only counts and offer separate preset binding, not certificate material', () => {
  const rows = nativeInboundRows([], [], ['tls-visual', 'other'], [], [], undefined,
    [{ name: 'tls-visual', target_count: 2, bindable_count: 1 }])
  assert.deepEqual(rows.map(row => row.kind), ['other', 'tls'])
  assert.equal(rows[1].protocol, 'TLS')
  assert.equal(rows[1].editable, false)
  assert.equal(rows[1].address, '—')
  assert.ok(rows[1].detail.includes('2'))
  assert.ok(rows[1].detail.includes('1'))
  assert.equal(JSON.stringify(rows).includes('secret-sni.example.org'), false)
  assert.equal(JSON.stringify(rows).includes('secret-private-key'), false)
})
