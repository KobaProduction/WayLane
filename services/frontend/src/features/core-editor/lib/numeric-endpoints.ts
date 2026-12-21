import type { InboundFormCapabilities } from './xray-inbound-form-projection'
import type { Inbound, Outbound, Profile } from '@waylane/xray-config-kit'
import { stripSparseOutboundEnvelope } from './outbound-editor-json'
import { createDefaultInboundForProtocol, createDefaultOutbound } from '@waylane/xray-config-kit'
import { orderedProtocols, protocolLabel, type EndpointSummary } from '../model/endpoint-catalog'
import { applyInboundEditorCreationDefaults } from './xray-inbound-defaults'

type InboundProtocol = Exclude<Inbound['protocol'], 'unmanaged'>

export function inboundProtocolOptions(caps: InboundFormCapabilities) {
  const values = caps.protocolOrder.filter((key): key is InboundProtocol =>
    !!caps.protocols[key] && key !== 'dokodemo-door' && key !== 'unmanaged')
  return orderedProtocols(values.map(value => ({ value })))
}

export function newInbound(protocol: InboundProtocol, port: number) {
  return applyInboundEditorCreationDefaults(createDefaultInboundForProtocol({ protocol, port, clientDefaults: 'empty' }))
}

function listenerAddress(row: Inbound) {
  const listen = 'listen' in row ? row.listen : ''
  if (!('port' in row) || row.port === undefined) return listen || '—'
  const port = typeof row.port === 'object' ? JSON.stringify(row.port) : String(row.port)
  if (!listen) return port
  const host = listen.includes(':') && !listen.startsWith('[') ? `[${listen}]` : listen
  return `${host}:${port}`
}

export function describeInbound(row: Inbound): EndpointSummary {
  const transport = 'transport' in row ? row.transport?.type : undefined
  const security = 'security' in row ? row.security?.type : undefined
  const detail = [transport === row.protocol ? undefined : transport, security === 'none' ? undefined : security]
    .filter(Boolean).join(' · ').toUpperCase()
  const legacy = row.protocol === 'dokodemo-door'
  return {
    name: row.tag ?? '', protocols: [protocolLabel(row.protocol)], address: listenerAddress(row), detail,
    searchAliases: legacy ? 'tunnel' : row.protocol === 'tunnel' ? 'dokodemo-door' : undefined,
  }
}

const proxyProtocols = ['vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'http', 'wireguard', 'hysteria', 'masque', 'loopback'] as const
const protocolValues = [...proxyProtocols, 'direct', 'block', 'dns'] as const
export const outboundOptions = orderedProtocols(protocolValues.map(value => ({ value })))
export type OutboundProtocolOption = typeof protocolValues[number]

export type SwitchableProtocol = 'freedom' | 'blackhole' | 'dns' | (typeof proxyProtocols)[number]

export function switchableProtocol(value: string): SwitchableProtocol {
  if (value === 'direct') return 'freedom'
  if (value === 'block') return 'blackhole'
  return value as SwitchableProtocol
}

export function newOutbound(value: OutboundProtocolOption): Outbound {
  const created = createDefaultOutbound({ protocol: switchableProtocol(value), tag: '' })
  return stripSparseOutboundEnvelope(created as Record<string, unknown>) as Outbound
}

export function outboundUsage(profile: Profile | null) {
  const counts = new Map<string, number>()
  for (const rule of profile?.routing?.rules ?? []) {
    const tag = rule.outboundTag?.trim()
    if (tag) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  }
  return counts
}

export function describeOutbound(row: Outbound, usage: Map<string, number>): EndpointSummary {
  const name = row.tag ?? ''
  return {
    name, protocols: [protocolLabel(row.protocol)], usage: usage.get(name) ?? 0,
    searchAliases: 'sendThrough' in row ? row.sendThrough : undefined,
  }
}
