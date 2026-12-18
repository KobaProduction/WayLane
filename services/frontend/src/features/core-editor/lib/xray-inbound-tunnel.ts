import type { Inbound } from '@waylane/xray-config-kit'
import { isPlainRecord } from '@/shared/lib/is-plain-record'
import { normalizeTunnelNetworkForKit } from './sanitize-inbound'

export function isTunnelInboundProtocol(protocol: string): boolean {
  return protocol === 'tunnel' || protocol === 'dokodemo-door'
}

function tunnelLegacySettingsRecord(inbound: Inbound): Record<string, unknown> {
  const s = (inbound as Record<string, unknown>).settings
  return s !== null && typeof s === 'object' && !Array.isArray(s) ? (s as Record<string, unknown>) : {}
}

/** Kit canonical field `address` (Xray imports `settings.address`). */
export function tunnelAddressForForm(inbound: Inbound): string {
  const r = inbound as Record<string, unknown>
  if (typeof r.address === 'string') {
    return r.address.trim()
  }
  const s = tunnelLegacySettingsRecord(inbound)
  const v = s.rewriteAddress ?? s.address
  if (typeof v === 'string') {
    return v.trim()
  }
  return v != null ? String(v) : ''
}

/** Kit canonical field `targetPort` (Xray imports `settings.port`). */
export function tunnelTargetPortForForm(inbound: Inbound): string {
  const r = inbound as Record<string, unknown>
  const tp = r.targetPort
  if (tp !== undefined && tp !== null && tp !== '') return String(tp)
  const s = tunnelLegacySettingsRecord(inbound)
  const v = s.rewritePort ?? s.port
  if (v === undefined || v === null || v === '') return ''
  return String(v)
}

/** Kit canonical field `network` (tcp | udp | tcp,udp). */
export function tunnelNetworkSelectValue(inbound: Inbound): string {
  const r = inbound as Record<string, unknown>
  const top = r.network
  if (typeof top === 'string') return normalizeTunnelNetworkForKit(top)
  const s = tunnelLegacySettingsRecord(inbound)
  const fromLegacy = s.network ?? s.allowedNetwork
  if (typeof fromLegacy === 'string') return normalizeTunnelNetworkForKit(fromLegacy)
  return normalizeTunnelNetworkForKit(undefined)
}

export function tunnelFollowRedirectForForm(inbound: Inbound): string {
  const r = inbound as Record<string, unknown>
  if (typeof r.followRedirect === 'boolean') return r.followRedirect ? 'true' : 'false'
  const s = tunnelLegacySettingsRecord(inbound)
  return s.followRedirect === true || s.followRedirect === 'true' ? 'true' : 'false'
}

function stringPortMap(source: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) result[key] = value != null ? String(value) : ''
  return result
}

function rawTunnelPortMap(raw: unknown): Record<string, unknown> | null {
  if (!Array.isArray(raw)) return null
  for (const patch of raw) {
    if (isPlainRecord(patch) && patch.path === '/settings/portMap' && isPlainRecord(patch.value)) return patch.value
  }
  return null
}

/** Reads kit `portMap` first; falls back to legacy raw patch or `settings.portMap` until sanitize runs. */
function tunnelPortMapFromInbound(inbound: Inbound): Record<string, string> | null {
  const { portMap, raw } = inbound as Record<string, unknown>
  const rawPortMap = isPlainRecord(portMap) ? null : rawTunnelPortMap(raw)
  if (rawPortMap) return stringPortMap(rawPortMap)
  const source = isPlainRecord(portMap) ? portMap : tunnelLegacySettingsRecord(inbound).portMap
  if (!isPlainRecord(source)) return null
  const normalized = stringPortMap(source)
  return Object.keys(normalized).length ? normalized : null
}

export function readTunnelPortMapRowsFromInbound(inbound: Inbound): { listenPort: string; target: string }[] {
  const pm = tunnelPortMapFromInbound(inbound)
  if (!pm) return []
  return Object.entries(pm)
    .sort((a, b) => {
      const na = Number.parseInt(a[0], 10)
      const nb = Number.parseInt(b[0], 10)
      if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb
      return a[0].localeCompare(b[0])
    })
    .map(([listenPort, target]) => ({ listenPort, target: target != null ? String(target) : '' }))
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
