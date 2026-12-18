import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Inbound } from '@waylane/xray-config-kit'
import { applyInboundEditorCreationDefaults } from './xray-inbound-defaults'
import { applyHysteriaSalamanderToStreamAdvanced, hysteriaSalamanderSettingsForForm } from './xray-inbound-salamander'

test('inbound creation preserves identity while applying protocol-owned defaults', () => {
  const tunnel = { tag: 'local-example', protocol: 'tunnel', listen: '127.0.0.1', port: 3128, network: 'tcp' } as Inbound
  const created = applyInboundEditorCreationDefaults(tunnel)
  assert.deepEqual(created, { ...tunnel, network: 'tcp,udp' })
  assert.equal((tunnel as { network?: string }).network, 'tcp')
  const mixed = { ...tunnel, protocol: 'mixed', udp: true, auth: 'password', accounts: [] } as Inbound
  assert.deepEqual(applyInboundEditorCreationDefaults(mixed), { ...mixed, udp: false, auth: 'noauth', accounts: undefined, ip: '127.0.0.1' })
})

test('Salamander reads canonical UDP masks before legacy and preserves other layers on edit', () => {
  const legacy = { type: 'salamander', settings: { password: 'legacy-test-only' } }
  const canonical = { type: 'salamander', settings: { password: 'canonical-test-only', packetSize: 64 } }
  const other = { type: 'fixture-mask', settings: {} }
  const inbound = { protocol: 'hysteria', transport: { type: 'hysteria', udpmasks: [legacy] },
    streamAdvanced: { finalmask: { udp: [other, canonical] } } } as unknown as Inbound
  assert.deepEqual(hysteriaSalamanderSettingsForForm(inbound), { password: 'canonical-test-only', packetSize: '64' })
  assert.deepEqual(applyHysteriaSalamanderToStreamAdvanced(inbound, undefined), { finalmask: { udp: [other] } })
  assert.deepEqual(applyHysteriaSalamanderToStreamAdvanced(inbound, { password: ' replacement-test-only ' }),
    { finalmask: { udp: [other, { type: 'salamander', settings: { password: 'replacement-test-only' } }] } })
})
