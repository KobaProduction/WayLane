import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EndpointFields } from './endpoint-fields'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { endpointLabels } from '../../model/blaze/endpoint-selection'
import { outboundProtocols, outboundSecurity, outboundSelection, outboundTransports } from '../../model/blaze/outbound-protocol'
import { endpointChange, initialEndpoint, transportOptions } from '../../model/blaze/endpoint-draft'
import { realityOutbound } from './native-egress-fields'

test('Outbound creation lists each protocol once and keeps every endpoint variant reachable', () => {
  const labels = outboundProtocols.map(kind => endpointLabels[kind])
  assert.deepEqual(labels, ['VLESS', 'VMess', 'Trojan', 'Shadowsocks', 'SOCKS5', 'HTTP', 'Snell', 'TUIC', 'Hysteria2', 'AnyTLS', 'NaiveProxy'])
  const reachable = new Set<string>(outboundProtocols)
  for (const protocol of ['vless', 'vmess', 'trojan'] as const) {
    for (const entry of [...outboundTransports(protocol), ...outboundSecurity(protocol, 'none', false)]) {
      reachable.add(entry.value)
    }
  }
  assert.deepEqual(reachable, new Set(Object.keys(endpointLabels)))
})

test('REALITY needs the VLESS capability, and VMess has no ShadowTLS or XHTTP', () => {
  assert.deepEqual(outboundSecurity('vless', 'none', true).map(o => o.label), ['none', 'TLS', 'REALITY', 'ShadowTLS'])
  assert.deepEqual(outboundSecurity('vmess', 'none', true).map(o => o.label), ['none', 'TLS'])
  assert.deepEqual(outboundSecurity('trojan', 'none', true).map(o => o.label), ['none', 'TLS', 'ShadowTLS'])
  assert.deepEqual(outboundTransports('vmess').map(o => o.label), ['TCP', 'WebSocket'])
  assert.deepEqual(outboundTransports('vless').map(o => o.label), ['TCP', 'WebSocket', 'XHTTP'])
})

test('Switching to WebSocket excludes hidden ShadowTLS fields, and TCP omits the path', () => {
  const draft = { ...initialEndpoint({ kind: 'vless' }, true), name: 'edge', address: 'edge.example.org:443',
    path: '/test', sni: 'edge.example.org', wrapper_password: 'fixture', uuid: '03bcc85a-c063-4386-b042-07dea56e9bf7' }
  const base = { name: draft.name, address: draft.address, uuid: draft.uuid, direction: 'outbound', create: true, operation: 'endpoint_edit' }
  const change = (kind: 'ws-vless' | 'vless' | 'shadowtls-vless') =>
    endpointChange(draft, { item: { kind }, direction: 'outbound' }, true)
  assert.deepEqual(change('ws-vless'), { ...base, protocol: 'ws-vless', path: draft.path })
  assert.deepEqual(change('vless'), { ...base, protocol: 'vless' })
  assert.deepEqual(change('shadowtls-vless'), { ...base, protocol: 'shadowtls-vless', sni: draft.sni, wrapper_password: 'fixture' })
})

test('Switching Trojan to VLESS with REALITY shows UUID instead of the Trojan password', () => {
  const { selected, reality } = outboundSelection({ kind: 'trojan' }, 'vless', { transport: 'vless', security: 'reality' })
  const fields = transportOptions(selected, 'outbound')
  const draft = initialEndpoint(selected, true)
  const html = renderToStaticMarkup(createElement(EndpointFields, {
    draft, initial: draft, mode: fields, reality, pending: false, invalid: false, change: () => assert.fail(),
  }))
  assert.match(html, />UUID</)
  assert.match(html, />SNI</)
  assert.doesNotMatch(html, /coreEditor.presentation.password/)
})

test('REALITY submits exactly one native hop with the same outbound name', () => {
  const hop = { protocol: 'reality' as const, public_key: 'A'.repeat(43), endpoint: 'edge.example.org:443',
    sni: 'edge.example.org', user_id: '03bcc85a-c063-4386-b042-07dea56e9bf7' }
  assert.equal(realityOutbound('edge', { ...hop, public_key: '' }), null)
  assert.deepEqual(realityOutbound('edge', hop), { operation: 'egress_group_create', name: 'edge', path_name: 'edge', hops: [hop] })
})
