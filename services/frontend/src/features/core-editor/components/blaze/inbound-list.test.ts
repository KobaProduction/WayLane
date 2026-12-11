import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nativeInboundRows } from './inbound-list'

test('all saved native listeners appear in one PasarGuard list without leaking credential material', () => {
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
