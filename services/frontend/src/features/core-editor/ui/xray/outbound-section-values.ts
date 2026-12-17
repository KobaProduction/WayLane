
import { isBooleanParityField } from '../shared/xray-parity-form-control'
import { pruneSockoptObject } from '../shared/xray-stream-sockopt-editor'
import { MASQUE_OUTBOUND_FORM_KEYS } from '../../lib/masque-fields'
import { WIREGUARD_OUTBOUND_FORM_KEYS } from '../../lib/wireguard-outbound-settings'
import { flattenOutboundSettings, normalizeSettingsFromEditor, stripEmptyStreamSettingsFromRecord, stripSparseOutboundEnvelope } from '../../lib/outbound-editor-json'
import { outboundSettingToString } from '../../lib/xray-parity-value'
import { createDefaultOutbound, type getOutboundFormCapabilities, type Outbound, type StreamSettings } from '@waylane/xray-config-kit'
import { outboundMuxForProtocolSwitch, outboundStreamSettingsForProtocolSwitch } from '../../lib/outbound-stream-dynamic'

export const proxyProtocols = ['vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'http', 'wireguard', 'hysteria', 'masque', 'loopback'] as const

export const K_TAG = 'tag'
export const K_SEND = 'sendThrough'
export const K_PROTO = 'protocolUi'
export const ST_PREFIX = 'st_'

/** Kit exposes `vnext` / `servers` as JSON blobs — we flatten for editing and render this section instead. */
const SETTINGS_NESTED_ENDPOINT_KEYS = new Set(['vnext', 'servers'])

export const PROXY_ENDPOINT_PROTOCOLS = new Set(['vless', 'vmess', 'trojan', 'shadowsocks'])

/** Protocols with dedicated outbound UIs — do not show generic "Stream & Security" (kit may still flag `streamSettings`). */
export const OUTBOUND_NO_GENERIC_STREAM_UI = new Set<string>(['freedom', 'blackhole', 'dns'])

/** Parity manifest noise (not user-facing Xray JSON) — omit from the outbound settings grid. */
const OUTBOUND_SETTINGS_KIT_BLOCKLIST = new Set(['testseed'])

/**
 * Kit parity keys to hide in the outbound form (we render dedicated controls instead), or omit from JSON.
 * - hysteria: `version: 2` is fixed and persisted automatically.
 * - loopback: inbound tag picklist is filled from profile inbounds.
 */
const OUTBOUND_HIDDEN_SETTINGS_KEYS: Partial<Record<string, ReadonlySet<string>>> = {
  hysteria: new Set(['version']),
  loopback: new Set(['inboundTag']),
  dns: new Set(['network', 'address', 'port', 'userLevel', 'rules']),
  wireguard: new Set<string>(WIREGUARD_OUTBOUND_FORM_KEYS),
  masque: new Set<string>(MASQUE_OUTBOUND_FORM_KEYS),
}

function outboundHiddenSettingsKeys(protocol: string): ReadonlySet<string> | undefined {
  return OUTBOUND_HIDDEN_SETTINGS_KEYS[protocol]
}

/** Scalars edited in `OutboundProxyEndpointSection` — hide from parity grid to avoid duplicates. */
const ENDPOINT_SCALAR_KEYS_BY_PROTOCOL: Record<string, Set<string>> = {
  vless: new Set(['address', 'port', 'id', 'encryption', 'flow']),
  vmess: new Set(['address', 'port', 'id', 'alterId', 'security']),
  trojan: new Set(['address', 'port', 'password']),
  shadowsocks: new Set(['address', 'port', 'password', 'method']),
}

function filterKitSettingsKeys(protocol: string, keys: readonly string[]): string[] {
  const flatSkip = ENDPOINT_SCALAR_KEYS_BY_PROTOCOL[protocol] ?? new Set<string>()
  return keys.filter(k => !SETTINGS_NESTED_ENDPOINT_KEYS.has(k) && !flatSkip.has(k) && !OUTBOUND_SETTINGS_KIT_BLOCKLIST.has(k))
}


export type OutboundCaps = ReturnType<typeof getOutboundFormCapabilities>

function visibleSettingKeys(protocol: string, caps: OutboundCaps) {
  const flags = caps.settingsFields[protocol] ?? {}
  const hidden = outboundHiddenSettingsKeys(protocol)
  return filterKitSettingsKeys(protocol, caps.settingsFieldOrderByProtocol[protocol] ?? [])
    .filter(key => flags[key] !== false && !hidden?.has(key))
}

export function orderedSettingKeys(ob: Outbound | undefined, caps: OutboundCaps) {
  if (!ob || ob.protocol === 'unmanaged') return []
  const keys = visibleSettingKeys(ob.protocol, caps)
  const definitions = caps.settingsFieldDefinitions[ob.protocol]
  if (!definitions) return keys
  return [...keys].sort((a, b) => Number(!!definitions[a] && isBooleanParityField(definitions[a])) - Number(!!definitions[b] && isBooleanParityField(definitions[b])))
}

export function buildOutboundDetailFormValues(row: Outbound, caps: ReturnType<typeof getOutboundFormCapabilities>): Record<string, string> {
  if (row.protocol === 'unmanaged') return {}
  const protocolUi = row.protocol === 'freedom' ? 'direct' : row.protocol === 'blackhole' ? 'block' : row.protocol
  const settingsFlat = flattenOutboundSettings(row)
  const order = visibleSettingKeys(row.protocol, caps)
  const next: Record<string, string> = {
    [K_TAG]: row.tag,
    [K_SEND]: 'sendThrough' in row ? String(row.sendThrough ?? '') : '',
    [K_PROTO]: protocolUi,
  }
  for (const k of order) {
    const def = caps.settingsFieldDefinitions[row.protocol]?.[k]
    if (!def) continue
    next[`${ST_PREFIX}${k}`] = outboundSettingToString(settingsFlat[k], def)
  }
  return next
}


const FIELD_LABEL_MAP: Record<string, string> = {
  // Common proxy settings
  address: 'Server Address',
  port: 'Port',
  id: 'UUID',
  uuid: 'UUID',
  alterId: 'Alter ID',
  AlterID: 'Alter ID',
  security: 'Security',
  flow: 'Flow',
  encryption: 'Encryption',
  password: 'Password',
  method: 'Cipher Method',
  email: 'Email',
  level: 'User Level',
  userLevel: 'User Level',
  auth: 'Auth',
  udp: 'UDP',
  ip: 'IP',
  network: 'Network',
  tag: 'Tag',
  // WireGuard
  secretKey: 'Secret Key',
  publicKey: 'Public Key',
  preSharedKey: 'Pre-Shared Key',
  allowedIPs: 'Allowed IPs',
  // SOCKS / HTTP
  timeout: 'Timeout (s)',
  userPass: 'Accounts',
  followRedirect: 'Follow Redirect',
  // Loopback
  inboundTag: 'Inbound Tag',
  // Mux
  enabled: 'Enabled',
  concurrency: 'Concurrency',
  xudpConcurrency: 'XUDP Concurrency',
  xudpProxyUDP443: 'UDP Port 443',
  // Stream security
  serverName: 'Server Name (SNI)',
  fingerprint: 'Fingerprint',
  allowInsecure: 'Allow Insecure',
  alpn: 'ALPN Protocols',
  shortId: 'Short ID',
  spiderX: 'SpiderX',
  // Hysteria
  up: 'Upload Capacity (Mbps)',
  down: 'Download Capacity (Mbps)',
  upMbps: 'Upload (Mbps)',
  downMbps: 'Download (Mbps)',
  obfs: 'Obfuscation',
  recv_window: 'Receive Window',
  recv_window_conn: 'Receive Window (per conn)',
  disable_mtu_discovery: 'Disable MTU Discovery',
}

export function humanizeFieldName(raw: string): string {
  const mapped = FIELD_LABEL_MAP[raw]
  if (mapped) return mapped
  // Split CamelCase and lowercase-start camelCase
  return raw
    .replace(/([A-Z])/g, ' $1')
    .trim()
    .replace(/^./, s => s.toUpperCase())
}

export function vlessReverseTagFromSettings(settings: Record<string, unknown>): string {
  const reverse = settings.reverse
  if (typeof reverse === 'string') return reverse.trim()
  if (!reverse || typeof reverse !== 'object' || Array.isArray(reverse)) return ''
  const tag = (reverse as Record<string, unknown>).tag
  return typeof tag === 'string' ? tag.trim() : ''
}

export function hasVlessReverseSettings(settings: Record<string, unknown>): boolean {
  const reverse = settings.reverse
  if (typeof reverse === 'string') return reverse.trim().length > 0
  return !!reverse && typeof reverse === 'object' && !Array.isArray(reverse)
}

export function cloneOutbound(ob: Outbound): Outbound {
  return JSON.parse(JSON.stringify(ob)) as Outbound
}

function stripUndefinedPropertiesDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripUndefinedPropertiesDeep)
  if (!value || typeof value !== 'object') return value

  const next: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (child === undefined) continue
    next[key] = stripUndefinedPropertiesDeep(child)
  }
  return next
}

export function sanitizeOutboundForState(ob: Outbound): Outbound {
  return stripSparseOutboundEnvelope(stripUndefinedPropertiesDeep(ob) as Record<string, unknown>) as Outbound
}

export function getOutboundStreamSettingsRecord(ob: Outbound): Record<string, unknown> | null {
  const raw = (ob as { streamSettings?: unknown }).streamSettings
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw as Record<string, unknown>
}

export function outboundSockoptValue(ob: Outbound): Record<string, unknown> | undefined {
  const streamSettings = getOutboundStreamSettingsRecord(ob)
  const raw = streamSettings?.sockopt
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? ({ ...raw } as Record<string, unknown>) : undefined
}

export function patchOutboundSockopt(ob: Outbound, patchOutbound: (next: Outbound) => void, next: Record<string, unknown> | undefined) {
  const base = { ...(ob as Record<string, unknown>) }
  const streamSettings = { ...(getOutboundStreamSettingsRecord(ob) ?? {}) }
  const pruned = next === undefined ? undefined : pruneSockoptObject(next)
  if (pruned === undefined) delete streamSettings.sockopt
  else streamSettings.sockopt = pruned

  if (Object.keys(streamSettings).length === 0) delete base.streamSettings
  else base.streamSettings = streamSettings
  patchOutbound(stripEmptyStreamSettingsFromRecord(base) as Outbound)
}

export function outboundFinalmaskValue(ob: Outbound): Record<string, unknown> | undefined {
  const streamSettings = getOutboundStreamSettingsRecord(ob)
  const raw = streamSettings?.finalmask
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? ({ ...raw } as Record<string, unknown>) : undefined
}

export function finalmaskHasContent(value: Record<string, unknown> | undefined): boolean {
  return Boolean(
    value &&
    ((Array.isArray(value.tcp) && value.tcp.length > 0) ||
      (Array.isArray(value.udp) && value.udp.length > 0) ||
      (value.quicParams && typeof value.quicParams === 'object' && !Array.isArray(value.quicParams) && Object.keys(value.quicParams).length > 0)),
  )
}

export function patchOutboundFinalmask(ob: Outbound, patchOutbound: (next: Outbound) => void, next: Record<string, unknown> | undefined) {
  const base = { ...(ob as Record<string, unknown>) }
  const streamSettings = { ...(getOutboundStreamSettingsRecord(ob) ?? {}) }
  if (next === undefined) delete streamSettings.finalmask
  else streamSettings.finalmask = next

  if (Object.keys(streamSettings).length === 0) delete base.streamSettings
  else base.streamSettings = streamSettings
  patchOutbound(stripEmptyStreamSettingsFromRecord(base) as Outbound)
}

function simpleOutboundStreamSettingsForProtocolSwitch(ob: Outbound): Record<string, unknown> | undefined {
  const sockopt = pruneSockoptObject(outboundSockoptValue(ob))
  const finalmask = outboundFinalmaskValue(ob)
  const out: Record<string, unknown> = {}
  if (sockopt) out.sockopt = sockopt
  if (finalmask) out.finalmask = finalmask
  return Object.keys(out).length > 0 ? out : undefined
}

/** Merge into flattened settings, then canonicalize (`vnext` / `servers`) for storage. */
export function patchOutboundWithSettingsMerge(ob: Outbound, patchOutbound: (next: Outbound) => void, mut: (flat: Record<string, unknown>) => Record<string, unknown>) {
  const flat = { ...flattenOutboundSettings(ob) }
  const merged = mut(flat)
  patchOutbound({ ...(ob as object), settings: normalizeSettingsFromEditor(ob.protocol, merged) } as Outbound)
}

type SwitchableProtocol = 'freedom' | 'blackhole' | 'dns' | (typeof proxyProtocols)[number]

function switchableProtocol(value: string): SwitchableProtocol {
  if (value === 'direct') return 'freedom'
  if (value === 'block') return 'blackhole'
  return value as SwitchableProtocol
}

function envelopeForProtocol(ob: Outbound, protocol: SwitchableProtocol) {
  const storedStream = getOutboundStreamSettingsRecord(ob) ?? undefined
  if (OUTBOUND_NO_GENERIC_STREAM_UI.has(protocol)) return { streamSettings: simpleOutboundStreamSettingsForProtocolSwitch(ob) }
  const storedMux = 'mux' in ob ? ob.mux : undefined
  return {
    streamSettings: outboundStreamSettingsForProtocolSwitch(storedStream, protocol) as StreamSettings | undefined,
    mux: outboundMuxForProtocolSwitch(storedMux, protocol) as typeof storedMux,
    proxySettings: 'proxySettings' in ob ? ob.proxySettings : undefined,
  }
}

export function switchOutboundProtocol(ob: Outbound, value: string): Outbound {
  const protocol = switchableProtocol(value)
  const created = createDefaultOutbound({
    protocol, tag: ob.tag, sendThrough: 'sendThrough' in ob ? ob.sendThrough : undefined,
    ...envelopeForProtocol(ob, protocol),
  })
  return stripSparseOutboundEnvelope(created as Record<string, unknown>) as Outbound
}

const networkLabels: Readonly<Record<string, string>> = {
  tcp: 'TCP', kcp: 'mKCP', ws: 'WebSocket (ws)', h2: 'HTTP/2 (h2)', grpc: 'gRPC',
  xhttp: 'XHTTP', splithttp: 'SplitHTTP', xdrive: 'XDrive', masque: 'MASQUE', raw: 'RAW (TCP)',
}

export function outboundStreamNetworkSelectLabel(net: string) {
  return Object.prototype.hasOwnProperty.call(networkLabels, net) ? networkLabels[net] : net
}

/** Radix Select requires `value` to match an item; omit/blank/unknown stream `security` must map to `none`. */
export function normalizeOutboundStreamSecurity(raw: unknown): 'none' | 'tls' | 'reality' {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (s === 'tls' || s === 'reality' || s === 'none') return s
  return 'none'
}
