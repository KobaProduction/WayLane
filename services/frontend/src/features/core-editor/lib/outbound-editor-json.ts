import type { Outbound } from '@waylane/xray-config-kit'
import { deepPruneEmptyJsonObjects, stringifyVerifyPeerCertByName } from './xray-parity-value'
import { migrateWireguardOutboundLegacySettings } from './wireguard-outbound-settings'

/** Deep-prune empty objects; use for `streamSettings`, `mux`, `proxySettings`, etc. (avoid `{}` in JSON / profile). Preserves sockopt even if empty. */
export function normalizeOutboundStreamSettings(value: unknown): unknown {
  if (value == null) return undefined
  if (!isJsonRecord(value)) return value
  const copy = { ...value }
  const tls = normalizePeerNames(copy.tlsSettings)
  if (tls) copy.tlsSettings = tls
  return preserveOriginalSockopt(deepPruneEmptyJsonObjects(copy), copy.sockopt)
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizePeerNames(value: unknown): Record<string, unknown> | undefined {
  if (!isJsonRecord(value) || !('verifyPeerCertByName' in value)) return undefined
  const names = stringifyVerifyPeerCertByName(value.verifyPeerCertByName)
  const next = { ...value }
  if (names === undefined) delete next.verifyPeerCertByName
  else next.verifyPeerCertByName = names
  return next
}

function preserveOriginalSockopt(pruned: unknown, sockopt: unknown): unknown {
  if (!isJsonRecord(sockopt)) return pruned
  if (!isJsonRecord(pruned)) return { sockopt }
  pruned.sockopt = sockopt
  return pruned
}

export function stripEmptyStreamSettingsFromRecord<T extends Record<string, unknown>>(o: T): T {
  const ss = normalizeOutboundStreamSettings(o.streamSettings)
  if (ss === undefined) {
    if (!('streamSettings' in o)) return o
    const { streamSettings: _removed, ...rest } = o
    return rest as T
  }
  return { ...o, streamSettings: ss } as T
}

/**
 * Remove meaningless outbound envelope keys: `createDefaultOutbound` always spreads
 * `mux` / `proxySettings` / `streamSettings` / `targetStrategy` even when `undefined`,
 * which keeps `'mux' in ob` true and leaves accordions visible.
 */
export function stripSparseOutboundEnvelope<T extends Record<string, unknown>>(o: T): T {
  const next: Record<string, unknown> = { ...o }
  for (const key of ['mux', 'proxySettings'] as const) {
    if (!(key in next)) continue
    const raw = next[key]
    if (raw === undefined) {
      delete next[key]
      continue
    }
    const pruned = normalizeOutboundStreamSettings(raw)
    if (pruned === undefined) delete next[key]
    else next[key] = pruned
  }
  if ('targetStrategy' in next && next.targetStrategy === undefined) delete next.targetStrategy
  if ('sendThrough' in next) {
    const st = next.sendThrough
    if (st === undefined || st === null || String(st).trim() === '') delete next.sendThrough
  }
  return stripEmptyStreamSettingsFromRecord(next) as T
}

function compactSettingsUser(user: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(user)) {
    if (v === undefined || v === null) continue
    if (v === '') continue
    const pruned = typeof v === 'object' && v !== null && !Array.isArray(v) ? deepPruneEmptyJsonObjects(v) : v
    if (pruned === undefined) continue
    out[k] = pruned
  }
  return out
}

function normalizeVlessReverseSetting(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    try {
      const parsed = JSON.parse(trimmed) as unknown
      return normalizeVlessReverseSetting(parsed)
    } catch {
      return { tag: trimmed }
    }
  }
  if (typeof value !== 'object' || Array.isArray(value)) return undefined

  const pruned = deepPruneEmptyJsonObjects(value) as unknown
  if (!pruned || typeof pruned !== 'object' || Array.isArray(pruned)) return undefined
  return Object.keys(pruned as Record<string, unknown>).length > 0 ? (pruned as Record<string, unknown>) : undefined
}

type LegacyVnextEndpoint = { address?: string; port?: number; users?: Record<string, unknown>[] }

function flattenVnextLike(settings: Record<string, unknown>, protocol: 'vless' | 'vmess'): Record<string, unknown> {
  const endpoint = (settings.vnext as LegacyVnextEndpoint[] | undefined)?.[0]
  if (!endpoint) return { ...settings }
  const next = { ...settings }
  delete next.vnext
  next.address = endpoint.address
  next.port = endpoint.port
  copyVnextUserFields(next, endpoint.users?.[0] ?? {}, protocol)
  return next
}

function copyVnextUserFields(next: Record<string, unknown>, user: Record<string, unknown>, protocol: 'vless' | 'vmess'): void {
  next.id = user.id
  if (protocol === 'vless') {
    next.flow = user.flow != null && user.flow !== '' ? user.flow : ''
    next.encryption = user.encryption
  } else {
    next.security = user.security
    next.alterId = user.alterId
  }
  if (user.level !== undefined) next.level = user.level
  if (user.email !== undefined) next.email = user.email
  if (protocol === 'vmess' && user.experiments !== undefined) next.experiments = user.experiments
}

function flattenServersLike(settings: Record<string, unknown>, protocol: 'trojan' | 'shadowsocks'): Record<string, unknown> {
  const servers = settings.servers as Array<Record<string, unknown>> | undefined
  if (!servers?.[0]) return { ...settings }
  const s = servers[0]
  const next: Record<string, unknown> = { ...settings }
  delete next.servers
  for (const k of ['address', 'port', 'password', 'method', 'flow', 'level', 'email', 'uot', 'uotVersion'] as const) {
    if (s[k] !== undefined) next[k] = s[k]
  }
  if (protocol === 'shadowsocks' && s.ivCheck !== undefined) next.ivCheck = s.ivCheck
  return next
}

/** Flatten `vnext` / `servers` into scalar fields for form editing (matches JSON tab body shape). */
export function flattenOutboundSettings(ob: Outbound): Record<string, unknown> {
  if (ob.protocol === 'unmanaged') return {}
  const raw = ((ob as { settings?: Record<string, unknown> }).settings ?? {}) as Record<string, unknown>
  const p = ob.protocol
  if (p === 'vless' || p === 'vmess') return flattenVnextLike(raw, p)
  if (p === 'trojan' || p === 'shadowsocks') return flattenServersLike(raw, p)
  return { ...raw }
}

/** Xray rejects Hysteria outbound settings unless the required v2 discriminator is present. */
export function normalizeHysteriaOutboundSettings(settings: Record<string, unknown>): Record<string, unknown> {
  return { ...settings, version: 2 }
}

/** Hysteria2 share links imply TLS even though they commonly omit the generic `security` query parameter. */
export function normalizeOutboundShareUriForImport(uri: string): string {
  const schemeEnd = uri.indexOf(':')
  const scheme = schemeEnd >= 0 ? uri.slice(0, schemeEnd).toLowerCase() : ''
  if (scheme !== 'hysteria2' && scheme !== 'hy2') return uri

  const parsed = new URL(uri)
  if (!parsed.searchParams.has('security')) {
    parsed.searchParams.set('security', 'tls')
  }
  return parsed.toString()
}

function isOmittedEditorValue(value: unknown): boolean {
  return value === undefined || value === null || value === ''
}

function moveLegacyDnsValue(
  settings: Record<string, unknown>, legacy: string, key: string, normalize: (value: unknown) => unknown,
): void {
  if (!(legacy in settings)) return
  const value = settings[legacy]
  delete settings[legacy]
  if (settings[key] !== undefined) return
  const next = normalize(value)
  if (next !== undefined) settings[key] = next
}

function keepLegacyDnsValue(value: unknown): unknown {
  return isOmittedEditorValue(value) ? undefined : value
}

function normalizeLegacyDnsAddress(value: unknown): unknown {
  if (typeof value === 'string') return value.trim() || undefined
  return value == null ? undefined : value
}

/** Map older rewrite keys onto DNS settings without overwriting explicit values. */
function migrateLegacyDnsOutboundKeys(out: Record<string, unknown>): void {
  moveLegacyDnsValue(out, 'rewriteNetwork', 'network', keepLegacyDnsValue)
  moveLegacyDnsValue(out, 'rewriteAddress', 'address', normalizeLegacyDnsAddress)
  moveLegacyDnsValue(out, 'rewritePort', 'port', keepLegacyDnsValue)
}

function isBlankDnsValue(value: unknown): boolean {
  return isOmittedEditorValue(value) || (typeof value === 'string' && value.trim() === '')
}

function pruneDnsRule(raw: unknown): Record<string, unknown> | null {
  if (!isJsonRecord(raw)) return null
  const rule = { ...raw }
  for (const key of Object.keys(rule)) {
    if (rule[key] == null) delete rule[key]
  }
  if (Array.isArray(rule.domain) && rule.domain.length === 0) delete rule.domain
  if (isOmittedEditorValue(rule.qtype)) delete rule.qtype
  return Object.keys(rule).length > 0 ? rule : null
}

function pruneDnsRules(out: Record<string, unknown>): void {
  if (!Array.isArray(out.rules)) return
  const cleaned = out.rules.map(pruneDnsRule).filter(rule => rule !== null)
  if (cleaned.length === 0) delete out.rules
  else out.rules = cleaned
}

/** Drop empty DNS-outbound fields and keep the ordered rule list. */
export function pruneDnsOutboundSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const out = { ...settings }
  migrateLegacyDnsOutboundKeys(out)
  if (isOmittedEditorValue(out.network)) delete out.network
  if (out.address !== undefined && String(out.address).trim() === '') delete out.address
  if (isBlankDnsValue(out.port)) delete out.port
  if (isBlankDnsValue(out.userLevel) || out.userLevel === 0) delete out.userLevel
  pruneDnsRules(out)
  return out
}

function displayOutboundSettings(outbound: Outbound): Record<string, unknown> {
  const flat = flattenOutboundSettings(outbound)
  if (outbound.protocol === 'hysteria') return normalizeHysteriaOutboundSettings(flat)
  if (outbound.protocol === 'dns') return pruneDnsOutboundSettings(flat)
  return flat
}

function displayOutboundEnvelope(body: Record<string, unknown>, outbound: Record<string, unknown>): void {
  const stream = normalizeOutboundStreamSettings(outbound.streamSettings)
  if (stream !== undefined) body.streamSettings = stream
  if (outbound.sendThrough) body.sendThrough = outbound.sendThrough
  for (const key of ['mux', 'proxySettings'] as const) {
    const value = normalizeOutboundStreamSettings(outbound[key])
    if (value !== undefined) body[key] = value
  }
}

/** JSON body shown in the outbound editor (flattened proxy settings when applicable). */
export function outboundEditorBodyFromOutbound(ob: Outbound): Record<string, unknown> {
  if (ob.protocol === 'unmanaged') {
    return { protocol: 'unmanaged', tag: ob.tag, raw: (ob as { raw: unknown }).raw }
  }
  const body: Record<string, unknown> = { protocol: ob.protocol, tag: ob.tag, settings: displayOutboundSettings(ob) }
  displayOutboundEnvelope(body, ob as Record<string, unknown>)
  return body
}

function normalizeEditorVless(settings: Record<string, unknown>): Record<string, unknown> {
  const next = { ...settings }
  const reverse = normalizeVlessReverseSetting(next.reverse)
  if (next.flow === '') delete next.flow
  if (Array.isArray(next.vnext) && next.vnext.length === 0) delete next.vnext
  if (reverse) next.reverse = reverse
  else delete next.reverse
  for (const key of ['address', 'port', 'id', 'encryption', 'level', 'email'] as const) {
    if (isOmittedEditorValue(next[key])) delete next[key]
  }
  return next
}

function normalizeEditorVmess(settings: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(settings.vnext) && settings.vnext.length > 0) return { ...settings }
  const { address, port, id, alterId, security, level, email, experiments, ...rest } = settings
  if (address == null || port == null || id == null) return { ...settings }
  const user = compactSettingsUser({ id, alterId: alterId ?? 0, security, level, email, experiments })
  return { ...rest, vnext: [{ address, port, users: [user] }] }
}

function normalizeEditorTrojan(settings: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(settings.servers) && settings.servers.length > 0) return { ...settings }
  const { address, port, password, flow, level, email, ...rest } = settings
  if (address == null || port == null || password == null) return { ...settings }
  return { ...rest, servers: [compactSettingsUser({ address, port, password, flow, level, email })] }
}

function normalizeEditorShadowsocks(settings: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(settings.servers) && settings.servers.length > 0) return { ...settings }
  const { address, port, password, method, level, email, uot, uotVersion, ivCheck, ...rest } = settings
  if (address == null || port == null || password == null) return { ...settings }
  return {
    ...rest,
    servers: [compactSettingsUser({ address, port, password, method, level, email, uot, uotVersion, ivCheck })],
  }
}

export function normalizeSettingsFromEditor(protocol: string, settings: Record<string, unknown>): Record<string, unknown> {
  switch (protocol) {
    case 'vless': return normalizeEditorVless(settings)
    case 'vmess': return normalizeEditorVmess(settings)
    case 'trojan': return normalizeEditorTrojan(settings)
    case 'shadowsocks': return normalizeEditorShadowsocks(settings)
    case 'hysteria': return normalizeHysteriaOutboundSettings(settings)
    case 'dns': return pruneDnsOutboundSettings(settings)
    case 'wireguard': return migrateWireguardOutboundLegacySettings({ ...settings })
    default: return { ...settings }
  }
}

function readEditorEnvelope(outbound: Record<string, unknown>, body: Record<string, unknown>) {
  const raw = body.sendThrough !== undefined ? body.sendThrough : outbound.sendThrough
  const sendThrough = raw != null && String(raw).trim() !== '' ? String(raw) : undefined
  return {
    sendThrough,
    mux: normalizeOutboundStreamSettings(body.mux !== undefined ? body.mux : outbound.mux),
    proxySettings: normalizeOutboundStreamSettings(body.proxySettings !== undefined ? body.proxySettings : outbound.proxySettings),
  }
}

function setEditorEnvelope(outbound: Record<string, unknown>, envelope: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(envelope)) {
    if (value === undefined) delete outbound[key]
    else outbound[key] = value
  }
}

/** Merge the edited envelope; keep existing unknown keys and distinguish omitted from cleared stream settings. */
export function mergeEditorBodyIntoOutbound(ob: Outbound, body: Record<string, unknown>): Outbound {
  if (ob.protocol === 'unmanaged') return ob
  const protocol = (body.protocol as Outbound['protocol']) ?? ob.protocol
  const tag = body.tag != null ? String(body.tag) : ob.tag
  const stream = Object.prototype.hasOwnProperty.call(body, 'streamSettings') ? body.streamSettings : (ob as Record<string, unknown>).streamSettings
  const streamSettings = normalizeOutboundStreamSettings(stream)
  const settings = normalizeSettingsFromEditor(protocol, isJsonRecord(body.settings) ? body.settings : {})
  const next: Record<string, unknown> = { ...(ob as Record<string, unknown>), protocol, tag, settings }
  setEditorEnvelope(next, { ...readEditorEnvelope(ob as Record<string, unknown>, body), streamSettings })
  return next as Outbound
}
