import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Inbound } from '@waylane/xray-config-kit'
import { prepareInboundModification, rebuildInboundProtocol, rebuildInboundSecurity, rebuildInboundTransport } from './xray-inbound-transitions'

type VlessInbound = Extract<Inbound, { protocol: 'vless' }>

function vless(transport: Record<string, unknown> = { type: 'tcp' }): VlessInbound {
  return {
    protocol: 'vless', tag: 'local-example', listen: '127.0.0.1', port: 4443, transport,
    security: { type: 'tls', serverName: 'example.invalid' },
    clients: [{ protocol: 'vless', id: '11111111-1111-4111-8111-111111111111' }],
    flow: 'xtls-rprx-vision', encryption: 'none', decryption: 'fixture-only',
    fallbacks: [{ dest: 8000 }], streamAdvanced: { sockopt: { mark: 11 } },
  } as unknown as VlessInbound
}

test('replacing a transport preserves compatible native parts and omits TCP-only fallbacks on WebSocket', () => {
  const original = Object.freeze(vless())
  const rebuilt = rebuildInboundTransport(original, 'ws') as VlessInbound
  assert.equal(rebuilt.tag, original.tag)
  assert.equal(rebuilt.listen, original.listen)
  assert.equal(rebuilt.port, original.port)
  assert.equal(rebuilt.transport.type, 'ws')
  assert.deepEqual(rebuilt.security, original.security)
  assert.deepEqual(rebuilt.clients, original.clients)
  assert.deepEqual(rebuilt.streamAdvanced, original.streamAdvanced)
  assert.equal(rebuilt.decryption, original.decryption)
  assert.equal(rebuilt.fallbacks?.length ?? 0, 0)
  assert.equal(original.fallbacks?.length, 1)
})

test('security rebuild retains a compatible transport and switches unsupported WebSocket to TCP for REALITY', () => {
  const original = vless({ type: 'ws', path: '/local-fixture' })
  const withTls = rebuildInboundSecurity(original, 'tls') as VlessInbound
  assert.deepEqual(withTls.transport, original.transport)
  const withReality = rebuildInboundSecurity(original, 'reality') as VlessInbound
  assert.equal(withReality.transport.type, 'tcp')
  assert.equal(withReality.security.type, 'reality')
  assert.equal('privateKey' in withReality.security, false, 'never commit a default private key')
  assert.deepEqual(withReality.clients, original.clients)
  assert.deepEqual(withReality.streamAdvanced, original.streamAdvanced)
})

test('a different inbound protocol receives its own defaults but retains tag, explicit listen and port', () => {
  const original = vless()
  const next = rebuildInboundProtocol(original, 'tunnel') as Record<string, unknown>
  assert.equal(next.protocol, 'tunnel')
  assert.equal(next.tag, original.tag)
  assert.equal(next.listen, original.listen)
  assert.equal(next.port, original.port)
  assert.equal(next.network, 'tcp,udp')
  assert.equal('flow' in next, false)
  assert.equal('decryption' in next, false)
})

test('an edit applies none before transport rebuild and expands or removes VLESS form values exactly once', () => {
  const original = vless()
  const next = prepareInboundModification(original, {
    security: 'none', transport: 'ws', wireguard: { mtu: '', reserved: '' },
    vless: { encryption: '   ', decryption: '   ', flow: '   ' },
  }) as VlessInbound
  assert.equal(next.security.type, 'none')
  assert.equal(next.transport.type, 'ws')
  assert.equal(next.encryption, 'none')
  assert.equal('decryption' in next, false)
  assert.equal('flow' in next, false)
  assert.equal(original.decryption, 'fixture-only')
})
