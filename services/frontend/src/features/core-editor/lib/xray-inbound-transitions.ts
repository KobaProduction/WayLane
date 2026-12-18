import type { Fallback, Inbound, InboundPort, Transport } from '@waylane/xray-config-kit'
import { createDefaultInbound, createDefaultInboundForProtocol } from '@waylane/xray-config-kit'
import { canGenerateShadowsocksPassword } from '@/entities/core-config'
import { kitBuildsInboundTransport, transportCompatibleWithReality } from './inbound-form-options'
import { masqueInboundTlsSecurity } from './masque-fields'
import { normalizeWireguardInboundForCommit } from './wireguard-xray-fields'
import { applyInboundEditorCreationDefaults } from './xray-inbound-defaults'
import { shouldPersistInboundListen } from './xray-inbound-draft'

function kitArgsPreservingListenPort(inbound: Inbound): { tag: string; listen?: string; port?: InboundPort } {
  const args: { tag: string; listen?: string; port?: InboundPort } = { tag: inbound.tag ?? '' }
  if ('port' in inbound && inbound.port !== undefined) args.port = inbound.port
  if ('listen' in inbound && shouldPersistInboundListen(inbound.listen)) {
    args.listen = inbound.listen
  }
  return args
}

function inboundSupportsFallbacksModel(next: Inbound): boolean {
  return 'transport' in next && next.transport?.type === 'tcp'
}

function mergeVlessInboundStreamFields(prev: Inbound, next: Inbound): Inbound {
  if (prev.protocol !== 'vless' || next.protocol !== 'vless') return next
  const p = prev as { encryption?: string; decryption?: string; flow?: string; fallbacks?: Fallback[] }
  const merged = { ...next } as { encryption?: string; decryption?: string; flow?: string; fallbacks?: Fallback[] }
  if (p.encryption !== undefined) merged.encryption = p.encryption
  if (p.decryption !== undefined) merged.decryption = p.decryption
  if (p.flow !== undefined) merged.flow = p.flow
  if (p.fallbacks !== undefined && p.fallbacks.length > 0 && inboundSupportsFallbacksModel(next)) {
    merged.fallbacks = p.fallbacks
  }
  return merged as Inbound
}

function mergeTrojanInboundStreamFields(prev: Inbound, next: Inbound): Inbound {
  if (prev.protocol !== 'trojan' || next.protocol !== 'trojan') return next
  const p = prev as { fallbacks?: Fallback[] }
  const merged = { ...next } as { fallbacks?: Fallback[] }
  if (p.fallbacks !== undefined && p.fallbacks.length > 0 && inboundSupportsFallbacksModel(next)) {
    merged.fallbacks = p.fallbacks
  }
  return merged as Inbound
}

function mergeShadowsocksInboundStreamFields(prev: Inbound, next: Inbound): Inbound {
  if (prev.protocol !== 'shadowsocks' || next.protocol !== 'shadowsocks') return next
  const p = prev as { method?: string; password?: string; network?: string | string[] }
  const merged = { ...next } as { method?: string; password?: string; network?: string | string[] }
  if (p.method !== undefined) merged.method = p.method
  if (p.password !== undefined && canGenerateShadowsocksPassword(merged.method ?? '')) merged.password = p.password
  if (p.network !== undefined) merged.network = p.network
  return merged as Inbound
}

function mergeSecurityAcrossRebuild(prev: Inbound, next: Inbound): Inbound {
  if (!('security' in prev) || !prev.security || !('security' in next) || !next.security) return next
  if (prev.security.type !== next.security.type) return next
  return { ...next, security: prev.security } as Inbound
}

function mergeTransportAcrossRebuild(prev: Inbound, next: Inbound): Inbound {
  if (!('transport' in prev) || !prev.transport || !('transport' in next) || !next.transport) return next
  if (prev.transport.type !== next.transport.type) return next
  return { ...next, transport: prev.transport } as Inbound
}

function mergeStreamAdvancedAcrossRebuild(prev: Inbound, next: Inbound): Inbound {
  if (next.protocol === 'unmanaged' || next.protocol === 'tun') return next
  const streamAdvanced = (prev as { streamAdvanced?: unknown }).streamAdvanced
  if (!streamAdvanced || typeof streamAdvanced !== 'object' || Array.isArray(streamAdvanced)) return next
  return { ...next, streamAdvanced } as Inbound
}

function mergeClientsAcrossRebuild(prev: Inbound, next: Inbound): Inbound {
  if (prev.protocol !== next.protocol) return next
  if (!('clients' in prev) || !('clients' in next)) return next
  const clients = (prev as { clients?: unknown }).clients
  if (!Array.isArray(clients)) return next
  return { ...next, clients } as Inbound
}

function buildTransportReplacement(inbound: Inbound, transport: Transport['type']): Inbound | null {
  const args = { ...kitArgsPreservingListenPort(inbound), transport, clientDefaults: 'empty' as const }
  const type = 'security' in inbound ? inbound.security?.type : undefined
  const tls = type === 'tls' ? 'tls' as const : 'none' as const
  const security = type === 'reality' ? 'reality' as const : tls
  switch (inbound.protocol) {
    case 'vmess':
      return createDefaultInbound({ ...args, protocol: 'vmess', security: tls })
    case 'vless':
      return createDefaultInbound({ ...args, protocol: 'vless', security })
    case 'trojan':
      return createDefaultInbound({ ...args, protocol: 'trojan', security })
    case 'shadowsocks':
      return createDefaultInbound({ ...args, protocol: 'shadowsocks', security: tls })
    default:
      return null
  }
}

function retainInboundProtocolFields(original: Inbound, rebuilt: Inbound): Inbound {
  if (original.protocol === 'vless' && rebuilt.protocol === 'vless') {
    return mergeVlessInboundStreamFields(original, rebuilt)
  }
  if (original.protocol === 'trojan' && rebuilt.protocol === 'trojan') {
    return mergeTrojanInboundStreamFields(original, rebuilt)
  }
  if (original.protocol === 'shadowsocks' && rebuilt.protocol === 'shadowsocks') {
    return mergeShadowsocksInboundStreamFields(original, rebuilt)
  }
  return rebuilt
}

export function rebuildInboundTransport(inbound: Inbound, type: Transport['type']): Inbound | null {
  const rebuilt = buildTransportReplacement(inbound, type)
  if (!rebuilt) return null
  const retained = retainInboundProtocolFields(inbound, rebuilt)
  const security = mergeSecurityAcrossRebuild(inbound, retained)
  const advanced = mergeStreamAdvancedAcrossRebuild(inbound, security)
  return mergeClientsAcrossRebuild(inbound, advanced)
}

export type EditableInboundSecurity = 'none' | 'tls' | 'reality'

function buildInboundSecurityReplacement(inbound: Inbound, security: EditableInboundSecurity, transport?: Transport['type']): Inbound | null {
  const args = { ...kitArgsPreservingListenPort(inbound), transport, clientDefaults: 'empty' as const }
  const tlsOrNone = security === 'reality' ? 'tls' : security
  switch (inbound.protocol) {
    case 'hysteria':
      return createDefaultInbound({ ...kitArgsPreservingListenPort(inbound), protocol: 'hysteria', security: 'tls', clientDefaults: 'empty' })
    case 'vmess':
      return createDefaultInbound({ ...args, protocol: 'vmess', security: tlsOrNone })
    case 'vless':
      return createDefaultInbound({ ...args, protocol: 'vless', security })
    case 'trojan':
      return createDefaultInbound({ ...args, protocol: 'trojan', security })
    case 'shadowsocks':
      return createDefaultInbound({ ...args, protocol: 'shadowsocks', security: tlsOrNone })
    case 'masque':
      // Only an imported MASQUE inbound without TLS gets here (MASQUE offers TLS only).
      return { ...inbound, security: masqueInboundTlsSecurity(inbound.security) } as Inbound
    default:
      return null
  }
}

function clearRealitySecurityDefaults(next: Inbound): Inbound {
  if (!('security' in next) || next.security?.type !== 'reality') return next
  const clearedSecurity = { ...next.security }
  for (const key of Object.keys(clearedSecurity)) {
    if (key !== 'type' && key !== 'fingerprint') delete (clearedSecurity as Record<string, unknown>)[key]
  }
  return { ...next, security: clearedSecurity } as Inbound
}

function inboundTransportForSecurity(inbound: Inbound, security: EditableInboundSecurity): Transport['type'] {
  const stored = 'transport' in inbound ? (inbound.transport?.type ?? 'tcp') : 'tcp'
  const supportsReality = inbound.protocol === 'vless' || inbound.protocol === 'trojan'
  return supportsReality && security === 'reality' && !transportCompatibleWithReality(stored) ? 'tcp' : stored
}

export function rebuildInboundSecurity(inbound: Inbound, security: EditableInboundSecurity): Inbound | null {
  if (inbound.protocol === 'unmanaged' || inbound.protocol === 'wireguard' || !('transport' in inbound)) return null
  const transport = inboundTransportForSecurity(inbound, security)
  // Unsupported imported MASQUE/XDrive stays visible with its original validation error.
  const keepStored = !kitBuildsInboundTransport(inbound.protocol, transport)
  const rebuilt = buildInboundSecurityReplacement(inbound, security, keepStored ? undefined : transport)
  if (!rebuilt) return null
  const retained = retainInboundProtocolFields(inbound, keepStored ? { ...rebuilt, transport: inbound.transport } as Inbound : rebuilt)
  const withTransport = mergeTransportAcrossRebuild(inbound, retained)
  const withAdvanced = mergeStreamAdvancedAcrossRebuild(inbound, withTransport)
  const withClients = mergeClientsAcrossRebuild(inbound, withAdvanced)
  return security === 'reality' ? clearRealitySecurityDefaults(withClients) : withClients
}

type EditableInboundProtocol = Parameters<typeof createDefaultInboundForProtocol>[0]['protocol']

export function rebuildInboundProtocol(inbound: Inbound, protocol: EditableInboundProtocol): Inbound {
  const identity = kitArgsPreservingListenPort(inbound)
  return applyInboundEditorCreationDefaults(createDefaultInboundForProtocol({ protocol, ...identity, clientDefaults: 'empty' }))
}

export type InboundCommitFields = {
  security?: string
  transport?: Transport['type']
  wireguard: { mtu: string; reserved: string }
  vless: { encryption: string; decryption: string; flow: string }
}

function applyCommitSecurityChoice(inbound: Inbound, security: string | undefined): Inbound {
  if ('security' in inbound && inbound.security && security === 'none') {
    return { ...inbound, security: { type: 'none' } } as Inbound
  }
  return inbound
}

function applyCommitTransportChoice(inbound: Inbound, selected: Transport['type'] | undefined): Inbound {
  if (!('transport' in inbound) || !inbound.transport || !selected || selected === inbound.transport.type) return inbound
  return rebuildInboundTransport(inbound, selected) ?? inbound
}

function applyCommitVlessFields(inbound: Inbound, fields: InboundCommitFields['vless']): Inbound {
  if (inbound.protocol !== 'vless') return inbound
  const { encryption, decryption, flow } = fields
  const next = { ...inbound } as { encryption?: string; decryption?: string; flow?: string }
  next.encryption = encryption.trim() === '' ? 'none' : encryption
  if (decryption.trim() === '') delete next.decryption
  else next.decryption = decryption
  if (flow.trim() === '') delete next.flow
  else next.flow = flow.trim()
  return next as Inbound
}

export function prepareInboundModification(inbound: Inbound, fields: InboundCommitFields): Inbound {
  const normalized = normalizeWireguardInboundForCommit(inbound, fields.wireguard)
  const secured = applyCommitSecurityChoice(normalized, fields.security)
  const rebuilt = applyCommitTransportChoice(secured, fields.transport)
  return applyCommitVlessFields(rebuilt, fields.vless)
}
