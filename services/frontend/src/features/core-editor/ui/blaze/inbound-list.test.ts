import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nativeInboundRows } from '../../lib/blaze-inbound-projection'

test('all saved native listeners appear in one shared list without leaking credential material', () => {
  const rows = nativeInboundRows(
    [{ name: 'local-mixed', kind: 'mixed', address: '127.0.0.1:31001', has_credentials: true }],
    [{ name: 'managed-xhttp', bind_host: '10.20.30.40', port: 32001, path: '/private-up', has_private_decryption: true }],
    ['managed-xhttp', 'reality-peer', 'local-mixed'],
  )
  assert.deepEqual(rows.map(row => row.name), ['local-mixed', 'managed-xhttp', 'reality-peer'])
  assert.deepEqual(rows.map(row => row.kind), ['local', 'xhttp', 'other'])
  assert.deepEqual(rows.map(row => row.editable), [true, true, false])
  assert.equal(rows[1].protocol, 'VLESS')
  assert.match(rows[1].detail, /XHTTP/)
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
  assert.equal(rows[0].protocol, 'VLESS')
  assert.match(rows[0].detail, /REALITY/)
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
