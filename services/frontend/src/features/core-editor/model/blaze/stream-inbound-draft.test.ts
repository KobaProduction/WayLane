import { test } from 'node:test'
import assert from 'node:assert/strict'
import { type StreamSelection } from './inbound-protocol'
import { streamProtocols, securityChoices } from './endpoint-selection'
import { accessReplacement, newStreamDraft, streamChange, streamValidation } from './stream-inbound-draft'

const vless = { kind: 'vless', item: 'new' } as const
const uuid = '3faa83bd-1631-4ad9-9533-3399a40224b9'
const item = { name: 'edge', kind: 'vmess', address: '127.0.0.1:12345' } as const

test('Protocols are unique and only VLESS offers REALITY', () => {
  assert.deepEqual(Object.values(streamProtocols), ['VLESS', 'VMess', 'Trojan'])
  assert.deepEqual(securityChoices('vless', 'none').map(v => v.value), ['vless', 'tls-vless', 'reality'])
  assert.deepEqual(securityChoices('vmess', 'none').map(v => v.value), ['vmess', 'tls-vmess'])
  assert.deepEqual(securityChoices('trojan', 'none').map(v => v.value), ['trojan', 'tls-trojan'])
})

test('Transport changes preserve address and name without leaking inactive credential fields', () => {
  const draft = newStreamDraft(vless)
  assert.equal(streamValidation(vless, draft), 'inboundIncomplete')
  draft.name = 'first'
  draft.endpoint.uuid = uuid
  draft.endpoint.certificate = 'certificate'
  draft.endpoint.private_key = 'private'
  draft.kind = 'xhttp'
  assert.deepEqual(streamChange(vless, draft), {
    operation: 'xhttp_create', name: 'first', bind_host: '127.0.0.1', port: 18443, path: '/up',
  })
  draft.kind = 'vless'
  assert.deepEqual(streamChange(vless, draft), {
    operation: 'endpoint_edit', create: true, name: 'first', address: '127.0.0.1:18443', uuid,
    direction: 'inbound', protocol: 'vless',
  })
  draft.kind = 'tls-vless'
  assert.equal(streamChange(vless, draft)?.operation, 'endpoint_edit')
  draft.endpoint.private_key = ''
  assert.equal(streamValidation(vless, draft), 'inboundTlsRequired')
  assert.equal(streamChange(vless, draft), null)
})

test('Replacing a private XHTTP listener requires reviewing static access, creation does not', () => {
  const saved: StreamSelection = { kind: 'xhttp', item: {
    name: 'edge', bind_host: '127.0.0.1', port: 18443, path: '/up', has_private_decryption: true,
  } }
  const draft = newStreamDraft(saved)
  draft.kind = 'vless'
  draft.endpoint.uuid = uuid
  const change = streamChange(saved, draft)
  assert.equal(accessReplacement(change), 'switchToStaticTcp')
  assert.ok(change && !('confirm_access_replacement' in change))
  assert.equal(accessReplacement(streamChange(vless, draft)), null)
})

test('Changing TLS preserves the existing login, and never swaps the protocol', () => {
  const selection: StreamSelection = { kind: 'vmess', item }
  const draft = newStreamDraft(selection)
  draft.kind = 'tls-vmess'
  assert.equal(streamChange(selection, draft), null)
  draft.endpoint.certificate = 'certificate'
  draft.endpoint.private_key = 'private'
  assert.deepEqual(streamChange(selection, draft), {
    operation: 'inbound_switch', name: 'edge', previous: 'vmess', target: {
      operation: 'endpoint_edit', protocol: 'tls-vmess', direction: 'inbound', create: true, name: 'edge',
      address: '127.0.0.1:12345', certificate: 'certificate', private_key: 'private',
    },
  })
  draft.kind = 'reality'
  assert.equal(streamChange(selection, draft), null)
})

test('Saved REALITY edits keep existing key material, and XHTTP validates the bind address', () => {
  const selection: StreamSelection = { kind: 'reality', item: {
    name: 'first', bind_host: '0.0.0.0', port: 18443, target_count: 1, has_private_key: true, managed_users: true,
  } }
  const draft = newStreamDraft(selection)
  draft.port = '18444'
  assert.deepEqual(streamChange(selection, draft), {
    operation: 'reality_update', name: 'first', bind_host: '0.0.0.0', port: 18444, managed_users: true,
  })
  draft.kind = 'xhttp'
  assert.equal(streamChange(selection, draft), null)
  draft.bindHost = '127.0.0.1'
  assert.equal(accessReplacement(streamChange(selection, draft)), 'switchToXhttp')
})
