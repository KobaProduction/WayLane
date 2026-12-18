import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Inbound } from '@waylane/xray-config-kit'
import {
  applyPartialInbound,
  buildHysteriaInboundPatch,
  mergeTlsEchPatch,
  replaceInboundFinalmask,
  shouldPersistInboundListen,
} from './xray-inbound-draft'
import { buildTunnelInboundPatch } from './xray-inbound-tunnel'

function tunnelFixture() {
  return {
    protocol: 'dokodemo-door',
    tag: 'forward-local',
    listen: '127.0.0.1',
    port: 8080,
    settings: { address: '127.0.0.1' },
    portMap: { '8080': '127.0.0.1:8081' },
  } as unknown as Inbound
}

test('editing a legacy tunnel lifts operator fields without dropping an existing port map', () => {
  const original = Object.freeze(tunnelFixture())
  const patch = buildTunnelInboundPatch(original, { rewriteAddress: ' 127.0.0.2 ', rewritePort: '81.25', allowedNetwork: ' UDP ', followRedirect: false })
  assert.deepEqual(applyPartialInbound(original, patch), {
    protocol: 'tunnel', tag: 'forward-local', port: 8080, listen: '127.0.0.1',
    portMap: { '8080': '127.0.0.1:8081' }, address: '127.0.0.2', targetPort: 81, network: 'udp', followRedirect: false,
  })
  assert.equal(original.protocol, 'dokodemo-door')
  assert.ok('settings' in original)
})

test('inbound edits omit implicit listen, empty text and fallbacks without erasing unedited values', () => {
  const original = { protocol: 'vless', tag: 'fixture', port: 443, listen: '127.0.0.1', encryption: 'none', flow: 'vision', fallbacks: [{ dest: 8000 }] } as unknown as Inbound
  const next = applyPartialInbound(original, { listen: ' [::] ', flow: '  ', encryption: undefined, fallbacks: [] })
  assert.deepEqual(next, { protocol: 'vless', tag: 'fixture', port: 443, encryption: 'none' })
  for (const address of [undefined, '  ', '0.0.0.0', '::', '[::]']) assert.equal(shouldPersistInboundListen(address), false)
  assert.equal(shouldPersistInboundListen(' 127.0.0.1 '), true)
  assert.ok('fallbacks' in original)
})

function hysteriaFixture() {
  const salamander = { type: 'salamander', settings: { password: 'synthetic-legacy' } }
  return {
    protocol: 'hysteria', tag: 'hysteria-example', clients: [],
    transport: { type: 'hysteria', auth: 'synthetic-legacy', udpmasks: [salamander], udpIdleTimeout: 45, masquerade: { type: 'proxy', url: 'https://example.invalid' } },
    streamAdvanced: { sockopt: { mark: 11 } },
  } as unknown as Extract<Inbound, { protocol: 'hysteria' }>
}

test('Hysteria draft writes the canonical Salamander mask, not legacy transport fields', () => {
  const original = hysteriaFixture()
  const patch = buildHysteriaInboundPatch(original, original.transport, {
    udpIdleTimeout: 0, masquerade: { type: 'string', content: 'fixture' }, salamander: { password: ' synthetic-next ' },
  })
  assert.deepEqual(patch, {
    clients: [],
    transport: { type: 'hysteria', udpIdleTimeout: 0, masquerade: { type: 'string', content: 'fixture' } },
    streamAdvanced: { sockopt: { mark: 11 }, finalmask: { udp: [{ type: 'salamander', settings: { password: 'synthetic-next' } }] } },
  })
  assert.ok('udpmasks' in original.transport)
  assert.ok('auth' in original.transport)
})

test('finalmask edits synchronize the canonical quic sibling while retaining other stream settings', () => {
  const original = hysteriaFixture()
  const finalmask = { tcp: [], quicParams: { congestion: 'bbr' } }
  const next = replaceInboundFinalmask(original, finalmask) as unknown as { streamAdvanced: unknown; transport: Record<string, unknown> }
  assert.deepEqual(next.streamAdvanced, { sockopt: { mark: 11 }, finalmask, quicParams: { congestion: 'bbr' } })
  assert.notEqual((next.streamAdvanced as { quicParams: unknown }).quicParams, finalmask.quicParams)
  assert.equal('udpmasks' in next.transport, false)
  const removed = replaceInboundFinalmask(next as unknown as Inbound, undefined) as unknown as { streamAdvanced: unknown }
  assert.deepEqual(removed.streamAdvanced, { sockopt: { mark: 11 } })
})

test('TLS ECH writes only the recognized fields into echSockopt and leaves other TLS data intact', () => {
  const original = Object.freeze({ type: 'tls', serverName: 'example.invalid', echServerKeys: 'legacy', echSockopt: Object.freeze({ serverKeys: 'old', forceQuery: 'full', knownExtension: 42 }) })
  assert.deepEqual(mergeTlsEchPatch(original, { echServerKeys: 'new', echForceQuery: ' ' }), {
    type: 'tls', serverName: 'example.invalid', echSockopt: { serverKeys: 'new', knownExtension: 42 },
  })
  assert.deepEqual(mergeTlsEchPatch({ type: 'tls', echSockopt: { serverKeys: 'old' } }, { echServerKeys: undefined }), { type: 'tls' })
})
