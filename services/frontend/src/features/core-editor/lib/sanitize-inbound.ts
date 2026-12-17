import type { Inbound, Profile } from '@waylane/xray-config-kit'
import { coerceVerifyPeerCertByNameList } from './xray-parity-value'

/** xray-config-kit strict schema allows only these; empty or unknown values break compile. */
export function normalizeTunnelNetworkForKit(v: unknown): 'tcp' | 'udp' | 'tcp,udp' {
  if (typeof v !== 'string') return 'tcp,udp'
  const lower = v.trim().toLowerCase().replace(/\s+/g, '')
  if (lower === '' || lower === 'tcp+udp') return 'tcp,udp'
  if (lower === 'tcp,udp') return 'tcp,udp'
  if (lower === 'udp') return 'udp'
  if (lower === 'tcp') return 'tcp'
  return 'tcp,udp'
}

function isTunnelLikeInbound(ib: Inbound): boolean {
  return ib.protocol === 'tunnel' || ib.protocol === 'dokodemo-door'
}

function recordToPortMap(pm: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(pm)) out[k] = v != null ? String(v) : ''
  return out
}

/**
 * Migrates tunnel/dokodemo inbounds for the kit: flat parity fields (`address`, `targetPort`, `network`, …).
 * `portMap` stays as typed inbound fields; `normalizeProfile` in xray-config-kit lifts `raw` `/settings/portMap`.
 * A legacy top-level inbound `settings` object is Xray JSON shape only and fails `.strict()` inbound schema.
 */
export function normalizeTunnelInboundForKit(ib: Inbound): Inbound {
  if (!isTunnelLikeInbound(ib)) {
    if (!('portMap' in (ib as object))) return ib
    const draft = structuredClone(ib) as Record<string, unknown>
    delete draft.portMap
    return draft as unknown as Inbound
  }
  const draft = structuredClone(ib) as Record<string, unknown>
  const settings = asSettingsRecord(draft.settings)
  if (settings) liftLegacyTunnelFields(draft, settings)
  delete draft.settings
  draft.network = normalizeTunnelNetworkForKit(draft.network)
  return draft as unknown as Inbound
}

function asSettingsRecord(raw: unknown): Record<string, unknown> | undefined {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined
}

function liftLegacyTunnelFields(draft: Record<string, unknown>, settings: Record<string, unknown>): void {
  const address = settings.rewriteAddress ?? settings.address
  if (draft.address === undefined && typeof address === 'string' && address.trim() !== '') draft.address = address.trim()
  liftLegacyTargetPort(draft, settings.rewritePort ?? settings.port)
  liftLegacyNetwork(draft, settings.network ?? settings.allowedNetwork)
  if (draft.followRedirect === undefined && typeof settings.followRedirect === 'boolean') draft.followRedirect = settings.followRedirect
  liftLegacyPortMap(draft, settings.portMap)
}

function liftLegacyTargetPort(draft: Record<string, unknown>, value: unknown): void {
  if (draft.targetPort !== undefined || value === undefined || value === null || value === '') return
  const number = typeof value === 'number' ? value : Number(value)
  if (Number.isFinite(number)) draft.targetPort = Math.trunc(number)
}

function liftLegacyNetwork(draft: Record<string, unknown>, value: unknown): void {
  const current = draft.network
  const acceptsLegacy = current === undefined || (typeof current === 'string' && current.trim() === '')
  if (acceptsLegacy && typeof value === 'string' && value.trim() !== '') draft.network = normalizeTunnelNetworkForKit(value)
}

function liftLegacyPortMap(draft: Record<string, unknown>, value: unknown): void {
  const legacy = asSettingsRecord(value)
  const current = asSettingsRecord(draft.portMap)
  if (!legacy || Object.keys(legacy).length === 0) return
  if (draft.portMap === undefined || (current && Object.keys(current).length === 0)) {
    draft.portMap = recordToPortMap(legacy)
  }
}

/**
 * REALITY keys must be 32 raw bytes as base64url (no standard `+`/`/`). If present but malformed,
 * xray-config-kit rejects with XCK_SEMANTIC_INVALID_REALITY_PUBLIC_KEY — omit the field instead.
 */
function isValidRealityBase64UrlKey32(v: string): boolean {
  const t = v.trim()
  if (!t || !/^[A-Za-z0-9_-]+$/.test(t)) return false
  const padLen = (4 - (t.length % 4)) % 4
  const padded = t + '='.repeat(padLen)
  let bin: string
  try {
    bin = atob(padded.replace(/-/g, '+').replace(/_/g, '/'))
  } catch {
    return false
  }
  return bin.length === 32
}

function hasSecurityArrayValue(item: unknown): boolean {
  if (typeof item === 'string') return item.trim() !== ''
  return item !== '' && item !== null && item !== undefined
}

function sanitizeRealitySecurity(sanitized: Record<string, unknown>): void {
  const privateKey = String(sanitized.privateKey ?? '').trim()
  const publicKey = String(sanitized.publicKey ?? '').trim()
  const shortIds = sanitized.shortIds
  if (privateKey === '') sanitized.privateKey = 'YOUR_PRIVATE_KEY'
  if (publicKey === '' || publicKey === 'YOUR_PUBLIC_KEY' || !isValidRealityBase64UrlKey32(publicKey)) {
    delete sanitized.publicKey
  } else {
    sanitized.publicKey = publicKey
  }
  if (!Array.isArray(shortIds) || shortIds.length === 0) sanitized.shortIds = ['YOUR_SHORT_ID']
  if (sanitized.target === '' || sanitized.target === undefined) delete sanitized.target
}

/** Normalize security values while retaining other, unrecognized settings. */
function sanitizeSecurityArrays(inbound: Inbound): Inbound {
  if (!('security' in inbound) || !inbound.security || typeof inbound.security !== 'object') return inbound
  const sanitized = { ...inbound.security } as Record<string, unknown>
  for (const [key, value] of Object.entries(sanitized)) {
    if (key !== 'shortIds' && Array.isArray(value)) sanitized[key] = value.filter(hasSecurityArrayValue)
  }
  if ('verifyPeerCertByName' in sanitized) {
    const names = coerceVerifyPeerCertByNameList(sanitized.verifyPeerCertByName)
    if (names === undefined) delete sanitized.verifyPeerCertByName
    else sanitized.verifyPeerCertByName = names
  }
  if (sanitized.type === 'reality') sanitizeRealitySecurity(sanitized)
  return { ...inbound, security: sanitized } as Inbound
}

function isStreamPartOfType(value: unknown, type: string): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && (value as Record<string, unknown>).type === type
}

function sanitizeWireguardInbound(inbound: Inbound): Inbound {
  if (inbound.protocol !== 'wireguard') return inbound
  // The kit requires an array, but user peers are supplied by the backend.
  const draft = { ...inbound, peers: [] } as Record<string, unknown>
  if (Array.isArray(draft.address) && draft.address.length === 0) {
    delete draft.address
  }
  // The kit compiles `streamSettings` (and with it sockopt and finalmask) only when both transport and security
  // exist, and old editors could leave ws/tls behind on WireGuard inbounds, so pin them to tcp / none. A tcp or none
  // record is kept as it is, extras such as a tcp header included (the adapter strips tcpSettings from WireGuard
  // output), so an unedited import keeps its fingerprint and the verbatim source passthrough.
  if (!isStreamPartOfType(draft.transport, 'tcp')) draft.transport = { type: 'tcp' }
  if (!isStreamPartOfType(draft.security, 'none')) draft.security = { type: 'none' }
  return draft as unknown as Inbound
}

/** Normalize editor inbounds before validation/persistence without discarding user-managed client arrays. */
export function sanitizeProfileInbounds(profile: Profile): Profile {
  return {
    ...profile,
    inbounds: profile.inbounds.map(ib => sanitizeWireguardInbound(sanitizeSecurityArrays(normalizeTunnelInboundForKit(ib)))),
  }
}
