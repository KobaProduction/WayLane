import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getInboundFormCapabilities, type Inbound } from '@waylane/xray-config-kit'
import { buildInboundFormSnapshot } from './xray-inbound-form-projection'
import { readTunnelPortMapRowsFromInbound } from './xray-inbound-tunnel'

function projectionContext(mode: 'add' | 'edit', draft: Record<string, string> = {}) {
  const caps = getInboundFormCapabilities()
  return { mode, caps, readDraftValue: (key: string) => draft[key] }
}

test('saved XHTTP metadata and TLS ECH hydrate from their canonical subobjects', () => {
  const row = {
    protocol: 'vless', tag: 'fixture', port: 443, listen: '::',
    transport: { type: 'xhttp', path: '/local', extra: { sessionIDKey: 'fixture-id' } },
    security: { type: 'tls', echSockopt: { serverKeys: 'fixture-keys', forceQuery: 'full' } },
  } as unknown as Inbound
  const context = projectionContext('edit')
  context.caps = {
    ...context.caps,
    transportSettingsFieldOrderByType: { ...context.caps.transportSettingsFieldOrderByType, xhttp: ['sessionIDKey'] },
    transportSettingsFieldDefinitions: {
      ...context.caps.transportSettingsFieldDefinitions, xhttp: { sessionIDKey: { json: 'sessionIDKey', go: 'SessionIDKey', type: 'string' } },
    },
  }
  const next = buildInboundFormSnapshot(row, context, false, 'manual')
  assert.equal(next.listen, '')
  assert.equal(next.tr_sessionIDKey, 'fixture-id')
  assert.equal(next.sec_echServerKeys, 'fixture-keys')
  assert.equal(next.sec_echForceQuery, 'full')
})

test('an add draft retains raw transport input while a fresh edit uses the stored value', () => {
  const row = { protocol: 'vless', tag: 'fixture', transport: { type: 'xhttp', path: '/local' }, security: { type: 'none' } } as unknown as Inbound
  const context = projectionContext('add', { tr_headerConfig: '{"working":true}' })
  context.caps = {
    ...context.caps,
    transportSettingsFieldOrderByType: { ...context.caps.transportSettingsFieldOrderByType, xhttp: ['headerConfig'] },
    transportSettingsFieldDefinitions: {
      ...context.caps.transportSettingsFieldDefinitions, xhttp: { headerConfig: { json: 'headerConfig', go: 'HeaderConfig', type: 'json.RawMessage' } },
    },
  }
  assert.equal(buildInboundFormSnapshot(row, context, true, 'manual').tr_headerConfig, '{"working":true}')
  assert.equal(buildInboundFormSnapshot(row, { ...context, mode: 'edit' }, false, 'manual').tr_headerConfig, '')
})

test('a WireGuard dialog preserves invalid current text only while the same row stays open', () => {
  const row = { protocol: 'wireguard', tag: 'fixture', mtu: 1420, reserved: [1, 2, 3] } as unknown as Inbound
  const context = projectionContext('edit', { wgMtu: 'not a number', wgReserved: 'invalid' })
  const whileEditing = buildInboundFormSnapshot(row, context, true, 'manual')
  const afterSwitch = buildInboundFormSnapshot(row, context, false, 'manual')
  assert.equal(whileEditing.wgMtu, 'not a number')
  assert.equal(whileEditing.wgReserved, 'invalid')
  assert.equal(afterSwitch.wgMtu, '1420')
  assert.notEqual(afterSwitch.wgReserved, 'invalid')
})

test('Tunnel form projects old aliases but canonical fields and a typed port map take precedence', () => {
  const row = {
    protocol: 'dokodemo-door', tag: 'fixture', address: '127.0.0.2',
    settings: { rewriteAddress: '127.0.0.1', rewritePort: 3128, allowedNetwork: 'UDP', followRedirect: true },
    portMap: { '9001': '127.0.0.1:8001', '8080': '127.0.0.1:8081' },
    raw: [{ path: '/settings/portMap', value: { '1000': '127.0.0.1:1001' } }],
  } as unknown as Inbound
  const next = buildInboundFormSnapshot(row, projectionContext('edit'), false, 'manual')
  assert.equal(next.tunnelRewriteAddress, '127.0.0.2')
  assert.equal(next.tunnelRewritePort, '3128')
  assert.equal(next.tunnelAllowedNetwork, 'udp')
  assert.equal(next.tunnelFollowRedirect, 'true')
  assert.deepEqual(readTunnelPortMapRowsFromInbound(row), [
    { listenPort: '8080', target: '127.0.0.1:8081' }, { listenPort: '9001', target: '127.0.0.1:8001' },
  ])
})
