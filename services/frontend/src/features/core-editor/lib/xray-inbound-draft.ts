import type { Fallback, Inbound, Transport } from '@waylane/xray-config-kit'
import { isPlainRecord } from '@/shared/lib/is-plain-record'
import { normalizeTunnelNetworkForKit } from './sanitize-inbound'
import { applyHysteriaSalamanderToStreamAdvanced } from './xray-inbound-salamander'
import { patchInboundXhttpTransport } from './xray-inbound-xhttp'

export function shouldPersistInboundListen(raw: string | undefined): boolean {
  if (raw === undefined) return false
  const t = raw.trim()
  if (t === '' || t === '0.0.0.0' || t === '::' || t === '[::]') return false
  return true
}

function setOrDelete(record: Record<string, unknown>, key: string, value: unknown): void {
  if (value === undefined) delete record[key]
  else record[key] = value
}

export function applyInboundTransportPatch(transport: Transport, patch: Record<string, unknown>): Transport {
  const current = transport as Record<string, unknown>
  const record = transport.type === 'xhttp' ? patchInboundXhttpTransport(current, patch) : { ...current }
  if (transport.type !== 'xhttp') {
    for (const [key, value] of Object.entries(patch)) setOrDelete(record, key, value)
  }
  record.type = transport.type
  return record as Transport
}

const SPECIAL_INBOUND_PATCH_KEYS = new Set(['encryption', 'decryption', 'flow', 'fallbacks'])

function patchOptionalInboundText(base: Record<string, unknown>, patch: Record<string, unknown>, key: string): void {
  if (!(key in patch)) return
  const value = patch[key]
  if (typeof value === 'string' && value.trim() === '') delete base[key]
  else if (value !== undefined) base[key] = value
}

function patchSpecialInboundFields(base: Record<string, unknown>, patch: Partial<Inbound>): void {
  const record = patch as Record<string, unknown>
  for (const key of ['encryption', 'decryption', 'flow']) patchOptionalInboundText(base, record, key)
  if ('listen' in patch && !shouldPersistInboundListen(patch.listen as string | undefined)) delete base.listen
  if ('fallbacks' in patch) {
    const value = patch.fallbacks as Fallback[] | undefined
    setOrDelete(base, 'fallbacks', Array.isArray(value) && value.length === 0 ? undefined : value)
  }
}

function normalizePatchedInboundNetwork(base: Record<string, unknown>): void {
  if (base.protocol === 'tunnel' || base.protocol === 'dokodemo-door') {
    base.network = normalizeTunnelNetworkForKit(base.network)
  }
  if (base.protocol === 'shadowsocks' && base.network !== undefined) {
    base.network = normalizeTunnelNetworkForKit(base.network)
  }
}

export function applyPartialInbound(inbound: Inbound, patch: Partial<Inbound>): Inbound {
  const base = { ...inbound } as Record<string, unknown>
  if (inbound.protocol === 'tunnel' || inbound.protocol === 'dokodemo-door') delete base.settings
  for (const [key, value] of Object.entries(patch)) {
    if (!SPECIAL_INBOUND_PATCH_KEYS.has(key)) setOrDelete(base, key, value)
  }
  patchSpecialInboundFields(base, patch)
  normalizePatchedInboundNetwork(base)
  return base as Inbound
}

export type TunnelPatchFields = Partial<{
  rewriteAddress: string
  rewritePort: string
  allowedNetwork: string
  followRedirect: boolean
}>

function optionalTunnelPort(raw: string): number | undefined {
  const text = raw.trim()
  const number = Number(text)
  return text !== '' && Number.isFinite(number) ? Math.trunc(number) : undefined
}

export function buildTunnelInboundPatch(inbound: Inbound, updates: TunnelPatchFields): Partial<Inbound> {
  const next: Record<string, unknown> = inbound.protocol === 'dokodemo-door' ? { protocol: 'tunnel' } : {}
  if (updates.rewriteAddress !== undefined) next.address = updates.rewriteAddress.trim() || undefined
  if (updates.rewritePort !== undefined) next.targetPort = optionalTunnelPort(updates.rewritePort)
  if (updates.allowedNetwork !== undefined) next.network = normalizeTunnelNetworkForKit(updates.allowedNetwork)
  if (updates.followRedirect !== undefined) next.followRedirect = updates.followRedirect
  return next as Partial<Inbound>
}

export type HysteriaServerPatch = {
  udpIdleTimeout?: number | undefined
  masquerade?: Record<string, unknown> | undefined
  salamander?: { password?: string; packetSize?: string } | undefined
}

function mergeMasquerade(
  current: unknown, patch: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!patch || Object.keys(patch).length === 0) return undefined
  const previous = current && typeof current === 'object' && !Array.isArray(current)
    ? current as Record<string, unknown> : {}
  const incomingType = typeof patch.type === 'string' ? patch.type : undefined
  const previousType = typeof previous.type === 'string' ? previous.type : undefined
  const merged = { ...(incomingType && incomingType !== previousType ? {} : previous), ...patch }
  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined || (typeof value === 'string' && value.trim() === '')) delete merged[key]
  }
  return Object.keys(merged).length === 0 ? undefined : merged
}

function patchHysteriaTransport(transport: Record<string, unknown>, patch: HysteriaServerPatch): void {
  // The editor never persists inbound Hysteria auth in streamSettings.
  delete transport.auth
  if ('udpIdleTimeout' in patch) {
    const value = patch.udpIdleTimeout
    setOrDelete(transport, 'udpIdleTimeout', Number.isNaN(value) ? undefined : value)
  }
  if ('masquerade' in patch) setOrDelete(transport, 'masquerade', mergeMasquerade(transport.masquerade, patch.masquerade))
  if ('salamander' in patch) delete transport.udpmasks
}

export function buildHysteriaInboundPatch(inbound: Inbound, transport: Transport, patch: HysteriaServerPatch): Partial<Inbound> {
  const next = { ...transport } as Record<string, unknown>
  patchHysteriaTransport(next, patch)
  const streamAdvanced = 'salamander' in patch
    ? applyHysteriaSalamanderToStreamAdvanced(inbound, patch.salamander)
    : (inbound as { streamAdvanced?: unknown }).streamAdvanced
  return { clients: [], transport: next as Transport, streamAdvanced } as Partial<Inbound>
}

export type TlsEchFormPatch = { echServerKeys?: string; echConfigList?: string; echForceQuery?: string }

export function mergeTlsEchPatch(security: Record<string, unknown>, patch: TlsEchFormPatch): Record<string, unknown> {
  const { echServerKeys: _server, echConfigList: _config, echForceQuery: _force, ...mergedSecurity } = security
  const mergedEch = { ...((security.echSockopt ?? {}) as Record<string, unknown>) }
  const keys = { echServerKeys: 'serverKeys', echConfigList: 'configList', echForceQuery: 'forceQuery' } as const
  for (const formName of Object.keys(keys) as (keyof TlsEchFormPatch)[]) {
    if (!(formName in patch)) continue
    const value = patch[formName]
    const key = keys[formName]
    if (value === undefined || value.trim() === '') delete mergedEch[key]
    else mergedEch[key] = value
  }
  if (Object.keys(mergedEch).length === 0) delete mergedSecurity.echSockopt
  else mergedSecurity.echSockopt = mergedEch
  return mergedSecurity
}

function streamAdvancedForFinalmask(
  current: Record<string, unknown>,
  finalmask: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const next = { ...current }
  if (finalmask === undefined) delete next.finalmask
  else next.finalmask = finalmask
  // The compiler gives this typed sibling precedence over finalmask.quicParams.
  if (isPlainRecord(finalmask?.quicParams)) next.quicParams = { ...finalmask.quicParams }
  else delete next.quicParams
  return next
}

export function replaceInboundFinalmask(inbound: Inbound, finalmask: Record<string, unknown> | undefined): Inbound {
  const next = { ...(inbound as Record<string, unknown>) }
  const advanced = streamAdvancedForFinalmask((next.streamAdvanced as Record<string, unknown> | undefined) ?? {}, finalmask)
  if (Object.keys(advanced).length > 0) next.streamAdvanced = advanced
  else delete next.streamAdvanced
  // Prefer canonical finalmask over legacy hysteria transport.udpmasks.
  if (inbound.protocol === 'hysteria' && inbound.transport.type === 'hysteria') {
    const transport: Record<string, unknown> = { ...inbound.transport }
    delete transport.udpmasks
    next.transport = transport
  }
  return next as Inbound
}
