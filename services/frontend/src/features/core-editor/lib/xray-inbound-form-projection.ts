import type { getInboundFormCapabilities, Inbound, XrayGeneratedFormField } from '@waylane/xray-config-kit'
import {
  canGenerateShadowsocksPassword,
  SHADOWSOCKS_ENCRYPTION_METHODS,
  vlessInboundEncryptionMethodForForm,
  vlessInboundEncryptionRawForForm,
} from '@/entities/core-config'
import { normalizeTunnelNetworkForKit } from './sanitize-inbound'
import { wireguardInboundFormTexts } from './wireguard-xray-fields'
import { shouldPersistInboundListen } from './xray-inbound-draft'
import { hysteriaSalamanderSettingsForForm } from './xray-inbound-salamander'
import { parseSniffingDestOverride } from './xray-inbound-sniffing'
import {
  isTunnelInboundProtocol,
  tunnelAddressForForm,
  tunnelFollowRedirectForForm,
  tunnelNetworkSelectValue,
  tunnelTargetPortForForm,
} from './xray-inbound-tunnel'
import { readInboundTransportField } from './xray-inbound-xhttp'
import { isJsonRawMessageField } from './xray-parity-field'
import { outboundSettingToString } from './xray-parity-value'

export type InboundDialogFormValues = Record<string, string>

const SECURITY_FIELD_PREFIX = 'sec_'
const TRANSPORT_FIELD_PREFIX = 'tr_'
export const REALITY_XVER_FIELD: XrayGeneratedFormField = { json: 'xver', go: 'Xver', type: 'uint64' }

export function listenAddressForForm(listen: string | undefined): string {
  return shouldPersistInboundListen(listen) ? listen!.trim() : ''
}

export function securityFieldName(jsonKey: string): string {
  return `${SECURITY_FIELD_PREFIX}${jsonKey}`
}

export function transportFieldName(jsonKey: string): string {
  return `${TRANSPORT_FIELD_PREFIX}${jsonKey}`
}

export function getInboundTransportRecord(inbound: Inbound): Record<string, unknown> | null {
  if (!('transport' in inbound) || !inbound.transport) return null
  return inbound.transport as unknown as Record<string, unknown>
}

export function getInboundSecurityRecord(inbound: Inbound): Record<string, unknown> | null {
  if (!('security' in inbound) || inbound.security?.type === 'none') return null
  return inbound.security as unknown as Record<string, unknown>
}

export type InboundFormCapabilities = ReturnType<typeof getInboundFormCapabilities>

export function getInboundSecurityFieldOrder(caps: InboundFormCapabilities, securityType: string): readonly string[] {
  const order = caps.securityFieldOrderByType[securityType] ?? []
  if (securityType !== 'reality' || order.includes('xver')) return order
  return ['xver', ...order]
}

export function getInboundSecurityFieldDefinition(caps: InboundFormCapabilities, securityType: string, key: string): XrayGeneratedFormField | undefined {
  return caps.securityFieldDefinitions[securityType]?.[key] ?? (securityType === 'reality' && key === 'xver' ? REALITY_XVER_FIELD : undefined)
}

export function vlessInboundFlowForForm(row: Inbound): string {
  if (row.protocol !== 'vless') return ''
  const r = row as Record<string, unknown>
  const top = r.flow
  if (typeof top === 'string') return top.trim()
  const s = r.settings
  if (s && typeof s === 'object' && !Array.isArray(s)) {
    const f = (s as Record<string, unknown>).flow
    if (typeof f === 'string') return f.trim()
  }
  return ''
}

export function isDisallowedShadowsocksMethod(method: string): boolean {
  return method.startsWith('x') || method === '2022-blake3-chacha20-poly1305'
}

export const CORE_EDITOR_SHADOWSOCKS_ENCRYPTION_METHODS = SHADOWSOCKS_ENCRYPTION_METHODS.filter(method => !isDisallowedShadowsocksMethod(method.value))

export function shadowsocksMethodFormValue(row: Inbound): string {
  if (row.protocol !== 'shadowsocks') return CORE_EDITOR_SHADOWSOCKS_ENCRYPTION_METHODS[0].value
  const m = 'method' in row ? row.method : undefined
  if (m === undefined || String(m).trim() === '') return CORE_EDITOR_SHADOWSOCKS_ENCRYPTION_METHODS[0].value
  const method = String(m)
  return isDisallowedShadowsocksMethod(method) ? CORE_EDITOR_SHADOWSOCKS_ENCRYPTION_METHODS[0].value : method
}

export function shadowsocksPasswordFormValue(row: Inbound): string {
  if (row.protocol !== 'shadowsocks') return ''
  if (!canGenerateShadowsocksPassword(shadowsocksMethodFormValue(row))) return ''
  const p = 'password' in row ? row.password : undefined
  return p === undefined || p === null ? '' : String(p)
}

/** Kit / Xray parity: top-level `network` (tcp | udp | tcp,udp), same normalization as tunnel. */
export function shadowsocksNetworkFormValue(row: Inbound): 'tcp' | 'udp' | 'tcp,udp' {
  if (row.protocol !== 'shadowsocks') return 'tcp,udp'
  const r = row as Record<string, unknown>
  const nw = r.network
  if (Array.isArray(nw)) {
    const parts = nw.map(v => String(v).trim().toLowerCase()).filter(Boolean)
    if (parts.includes('tcp') && parts.includes('udp')) return 'tcp,udp'
    if (parts.includes('udp') && !parts.includes('tcp')) return 'udp'
    if (parts.includes('tcp')) return 'tcp'
    return 'tcp,udp'
  }
  return normalizeTunnelNetworkForKit(nw)
}

function inboundSniffingFormValues(row: Inbound) {
  const value = 'sniffing' in row ? row.sniffing : null
  const sniff = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  return {
    sniffingEnabled: sniff?.enabled ? 'true' : 'false',
    sniffingDestOverride: JSON.stringify(parseSniffingDestOverride(sniff?.destOverride)),
    sniffingMetadataOnly: sniff?.metadataOnly ? 'true' : 'false',
    sniffingRouteOnly: sniff?.routeOnly ? 'true' : 'false',
  }
}

export function inboundTunnelFormValues(row: Inbound) {
  if (!isTunnelInboundProtocol(row.protocol)) {
    return {
      tunnelRewriteAddress: '',
      tunnelRewritePort: '',
      tunnelAllowedNetwork: 'tcp,udp',
      tunnelFollowRedirect: 'true',
    }
  }
  return {
    tunnelRewriteAddress: tunnelAddressForForm(row),
    tunnelRewritePort: tunnelTargetPortForForm(row),
    tunnelAllowedNetwork: tunnelNetworkSelectValue(row),
    tunnelFollowRedirect: tunnelFollowRedirectForForm(row),
  }
}

function inboundMasqueradeFormValues(row: Inbound) {
  const transport = row.protocol === 'hysteria' && row.transport.type === 'hysteria' ? row.transport : null
  const masquerade = transport?.masquerade
  const headers = masquerade?.headers
  return {
    hysteriaUdpIdleTimeout: transport?.udpIdleTimeout !== undefined ? String(transport.udpIdleTimeout) : '',
    hysteriaMasqueradeType: masquerade?.type ? String(masquerade.type) : '__none',
    hysteriaMasqueradeDir: typeof masquerade?.dir === 'string' ? masquerade.dir : '',
    hysteriaMasqueradeUrl: typeof masquerade?.url === 'string' ? masquerade.url : '',
    hysteriaMasqueradeRewriteHost: masquerade?.rewriteHost ? 'true' : 'false',
    hysteriaMasqueradeInsecure: masquerade?.insecure ? 'true' : 'false',
    hysteriaMasqueradeContent: typeof masquerade?.content === 'string' ? masquerade.content : '',
    hysteriaMasqueradeHeaders: headers && typeof headers === 'object' ? JSON.stringify(headers, null, 2) : '',
    hysteriaMasqueradeStatusCode: typeof masquerade?.statusCode === 'number' ? String(masquerade.statusCode) : '',
  }
}

function inboundSalamanderFormValues(row: Inbound) {
  const salamander = hysteriaSalamanderSettingsForForm(row)
  return {
    hysteriaObfsEnabled: salamander.password ? 'true' : 'false',
    hysteriaObfsPassword: salamander.password,
    hysteriaObfsPacketSize: salamander.packetSize,
  }
}

function inboundBasicFormValues(row: Inbound, mode: 'manual' | 'preset') {
  return {
    protocol: row.protocol,
    tag: row.tag,
    listen: listenAddressForForm('listen' in row ? row.listen : undefined),
    port: 'port' in row && row.port !== undefined ? String(row.port) : '',
    vlessEncryptionMethod: vlessInboundEncryptionMethodForForm(row),
    encryption: vlessInboundEncryptionRawForForm(row) || 'none',
    decryption: 'decryption' in row ? (row.decryption ?? '') : '',
    vlessFlow: vlessInboundFlowForForm(row),
    shadowsocksMethod: shadowsocksMethodFormValue(row),
    shadowsocksPassword: shadowsocksPasswordFormValue(row),
    shadowsocksNetwork: shadowsocksNetworkFormValue(row),
    transport: 'transport' in row && row.transport ? row.transport.type : 'tcp',
    security: row.protocol === 'hysteria' ? 'tls' : 'security' in row && row.security ? row.security.type : 'none',
    realityKeyMode: mode,
  }
}

export function inboundTunFormValues(row: Inbound) {
  const value = row.protocol === 'tun' ? row as { name?: unknown; mtu?: unknown } : undefined
  return {
    tunName: typeof value?.name === 'string' ? String(value.name) : '',
    tunMtu: typeof value?.mtu === 'number' ? String(value.mtu) : '',
  }
}

export function inboundWireguardFormValues(row: Inbound, current: { mtu: string; reserved: string } | undefined) {
  const texts = wireguardInboundFormTexts(row, current)
  const secretKey = row.protocol === 'wireguard' ? (row as { secretKey?: unknown }).secretKey : undefined
  return {
    wgSecretKey: typeof secretKey === 'string' ? String(secretKey) : '',
    wgMtu: texts.mtu,
    wgReserved: texts.reserved,
  }
}

type InboundFormFieldValue = { name: string; value: string }

export function inboundSecurityReseedValues(row: Inbound, caps: InboundFormCapabilities): InboundFormFieldValue[] {
  const security = getInboundSecurityRecord(row)
  const type = security?.type
  if (!security || typeof type !== 'string') return []
  return getInboundSecurityFieldOrder(caps, type).flatMap(key => {
    const def = getInboundSecurityFieldDefinition(caps, type, key)
    return def ? [{ name: securityFieldName(key), value: outboundSettingToString(security[key], def) }] : []
  })
}

function hydrateSecurityFormFields(next: Partial<InboundDialogFormValues>, row: Inbound, caps: InboundFormCapabilities): void {
  for (const { name, value } of inboundSecurityReseedValues(row, caps)) next[name] = value
  const security = getInboundSecurityRecord(row)
  if (security?.type !== 'tls' || !security.echSockopt) return
  const ech = security.echSockopt as Record<string, unknown>
  const values = { echServerKeys: ech.serverKeys, echConfigList: ech.configList, echForceQuery: ech.forceQuery }
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === 'string') next[securityFieldName(key)] = value
  }
}

/** Receives read access to an existing draft, never the concrete form or a setter. */
type TransportHydration = {
  mode: 'add' | 'edit'
  readDraftValue: (key: string) => string | undefined
  caps: InboundFormCapabilities
}

type InboundTransportFieldValue = InboundFormFieldValue & { preserveDraft: boolean }

function projectTransportField(
  transport: Record<string, unknown>, type: string, key: string, context: TransportHydration,
): InboundTransportFieldValue | undefined {
  const definition = context.caps.transportSettingsFieldDefinitions[type]?.[key]
  if (!definition) return undefined
  const name = transportFieldName(key)
  if (context.mode === 'add' && isJsonRawMessageField(definition)) {
    const current = context.readDraftValue(name)
    if (typeof current === 'string' && current.trim() !== '') return { name, value: current, preserveDraft: true }
    return { name, value: '', preserveDraft: false }
  }
  const value = outboundSettingToString(readInboundTransportField(transport, type, key), definition)
  return { name, value, preserveDraft: false }
}

/** Reset copies an in-progress raw value into the snapshot; reseeding skips touching that control. */
export function inboundTransportReseedValues(row: Inbound, context: TransportHydration): InboundTransportFieldValue[] {
  const transport = getInboundTransportRecord(row)
  const type = transport?.type
  if (!transport || typeof type !== 'string' || type === '') return []
  const fields: InboundTransportFieldValue[] = []
  for (const key of context.caps.transportSettingsFieldOrderByType[type] ?? []) {
    const field = projectTransportField(transport, type, key, context)
    if (field) fields.push(field)
  }
  return fields
}

function hydrateTransportFormFields(next: Partial<InboundDialogFormValues>, row: Inbound, context: TransportHydration): void {
  for (const { name, value } of inboundTransportReseedValues(row, context)) next[name] = value
}

function readWireguardDraft(readDraftValue: TransportHydration['readDraftValue']) {
  return { mtu: readDraftValue('wgMtu') ?? '', reserved: readDraftValue('wgReserved') ?? '' }
}

export function buildInboundFormSnapshot(
  row: Inbound, context: TransportHydration, sameRow: boolean, realityMode: 'manual' | 'preset',
): Partial<InboundDialogFormValues> {
  const wireguardDraft = sameRow ? readWireguardDraft(context.readDraftValue) : undefined
  const next: Partial<InboundDialogFormValues> = {
    ...inboundBasicFormValues(row, realityMode),
    ...inboundMasqueradeFormValues(row),
    ...inboundSalamanderFormValues(row),
    ...inboundSniffingFormValues(row),
    ...inboundTunFormValues(row),
    ...inboundWireguardFormValues(row, wireguardDraft),
    ...inboundTunnelFormValues(row),
  }
  hydrateSecurityFormFields(next, row, context.caps)
  hydrateTransportFormFields(next, row, context)
  return next
}
