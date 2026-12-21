import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getInboundFormCapabilities } from '@waylane/xray-config-kit'
import { endpointSearchText, orderedProtocols } from '../model/endpoint-catalog'
import { outboundProtocols } from '../model/blaze/outbound-protocol'
import { newOutbound, outboundOptions, describeInbound, inboundProtocolOptions, newInbound, describeOutbound } from './numeric-endpoints'
import { securityOptions, transportOptions } from './stream-options'

test('protocol menus share names and order without transport variants or legacy choices', () => {
  const inbound = inboundProtocolOptions(getInboundFormCapabilities())
  const outbound = orderedProtocols(outboundProtocols.map(value => ({ value })))
  for (const options of [inbound, outboundOptions, outbound]) {
    const labels = options.map(option => option.label)
    assert.deepEqual(labels.slice(0, 3), ['VLESS', 'VMess', 'Trojan'])
    assert.equal(new Set(labels).size, labels.length)
    assert.equal(labels.some(value => /tls-|ws-|xhttp-|dokodemo-door|unmanaged/i.test(value)), false)
  }
  for (const { value } of inbound) assert.equal(newInbound(value, 18443).protocol, value)
  for (const { value } of outboundOptions) {
    const expected = value === 'direct' ? 'freedom' : value === 'block' ? 'blackhole' : value
    assert.equal(newOutbound(value).protocol, expected)
  }
})

test('endpoint search uses displayed fields, never protocol credentials', () => {
  const input = newInbound('vless', 18443)
  if (input.protocol !== 'vless') throw new Error('expected VLESS')
  const row = describeInbound({ ...input, tag: 'entry', listen: '::1', decryption: 'secret' })
  assert.equal(row.address, '[::1]:18443')
  assert.match(endpointSearchText(row), /entry VLESS .* TCP/)
  assert.doesNotMatch(endpointSearchText(row), /secret/)
  const output = describeOutbound({ ...newOutbound('direct'), tag: 'exit' }, new Map([['exit', 3]]))
  assert.equal(output.usage, 3)
})

test('stream choices preserve native keys and show unsupported REALITY as disabled', () => {
  assert.deepEqual(transportOptions(['ws', 'grpc', 'xhttp']).map(item => item.label), ['WebSocket', 'gRPC', 'XHTTP'])
  assert.deepEqual(securityOptions(['none', 'tls', 'reality'], 'off', 'unavailable'), [
    { value: 'none', label: 'off' }, { value: 'tls', label: 'TLS' },
    { value: 'reality', label: 'unavailable', disabled: true },
  ])
})
