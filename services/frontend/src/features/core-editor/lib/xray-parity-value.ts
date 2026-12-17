import type { RoutingBalancer, RoutingRule } from '@waylane/xray-config-kit'
import type { XrayGeneratedFormField } from '@waylane/xray-config-kit'

export type ParityFieldMode = 'scalar' | 'stringList' | 'json'

/**
 * Removes empty plain objects and string-map keys with empty values so optional
 * JSON fields (e.g. `attrs`) are omitted instead of persisting `{}` or `{"k":""}`.
 * Arrays are left unchanged (no element pruning).
 */
export function deepPruneEmptyJsonObjects(value: unknown): unknown {
  if (value == null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    const pruned = pruneObjectEntry(entry)
    if (pruned !== undefined) out[key] = pruned
  }
  return Object.keys(out).length === 0 ? undefined : out
}

function pruneObjectEntry(value: unknown): unknown {
  if (value == null || (typeof value === 'string' && value.trim() === '')) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) return value
  const pruned = deepPruneEmptyJsonObjects(value)
  return isEmptyPlainObject(pruned) ? undefined : pruned
}

/** Stringify a record for the JSON object UI; empty after prune becomes `''` so patches omit the key. */
export function stringifyJsonFormRecord(rec: Record<string, unknown>): string {
  const pruned = deepPruneEmptyJsonObjects(rec)
  if (pruned === undefined) return ''
  return JSON.stringify(pruned, null, 2)
}

function isEmptyPlainObject(v: unknown): boolean {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v as Record<string, unknown>).length === 0
}

const JSON_PARITY_TYPES = new Set(['XmuxConfig', 'StreamConfig', 'Bandwidth', 'UdpHop', 'Masquerade', 'WebhookRuleConfig'])
const STRING_LIST_PARITY_TYPES = ['StringList', '[]string', 'PortList', 'NetworkList']

function isJsonParityType(type: string): boolean {
  if (type.includes('json.RawMessage') || type.includes('map[') || type === 'StrategyConfig') return true
  if (JSON_PARITY_TYPES.has(type.replace(/^\*+/, ''))) return true
  return type.startsWith('[]') && !type.includes('string') && !type.includes('String')
}

/** Map Xray parity Go type string to a coarse editor mode. */
export function inferParityFieldMode(field: XrayGeneratedFormField): ParityFieldMode {
  const type = field.type
  if (isJsonParityType(type)) return 'json'
  if (STRING_LIST_PARITY_TYPES.some(name => type.includes(name))) return 'stringList'
  return 'scalar'
}

function normalizeParityFieldKey(field: XrayGeneratedFormField): string {
  return String(field.go || field.json || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase()
}

/**
 * Scalar parity fields default to one column in the outbound settings grid.
 * Add normalized keys here only when a specific field must span both columns.
 */
const OUTBOUND_SCALAR_FULL_WIDTH_GRID_KEYS = new Set(['testpre'])

export function outboundScalarParityFieldPrefersFullGridWidth(field: XrayGeneratedFormField): boolean {
  if (inferParityFieldMode(field) !== 'scalar') return false
  const key = normalizeParityFieldKey(field)
  return key.length > 0 && OUTBOUND_SCALAR_FULL_WIDTH_GRID_KEYS.has(key)
}

function stringifyRoutingObject(value: unknown, spacing?: number): string {
  if (isEmptyPlainObject(value)) return ''
  try {
    return JSON.stringify(value, null, spacing)
  } catch {
    return String(value)
  }
}

export function routingRuleFieldToString(rule: RoutingRule, jsonKey: string, field: XrayGeneratedFormField): string {
  const value = (rule as Record<string, unknown>)[jsonKey]
  if (value == null) return ''
  const mode = inferParityFieldMode(field)
  if (mode === 'json') return typeof value === 'string' ? value : stringifyRoutingObject(value, 2)
  if (mode === 'stringList' && Array.isArray(value)) return value.join('\n')
  if (mode === 'scalar' && typeof value === 'object') return stringifyRoutingObject(value)
  return String(value)
}

function splitParityList(raw: string): string[] {
  return raw.split(/[\n,]+/).map(item => item.trim()).filter(Boolean)
}

function parseParityScalar(type: string, value: string): string | number | boolean {
  if (type === 'bool') return value === 'true' || value === '1'
  if (!type.includes('int') && type !== 'byte') return value
  const number = Number(value)
  return Number.isFinite(number) ? number : value
}

function parsePrunedParityJson(trimmed: string): unknown {
  return deepPruneEmptyJsonObjects(JSON.parse(trimmed) as unknown)
}

type ParsedRoutingValue = { value: unknown; clearDomains?: boolean; clearDomain?: boolean }

function parseRoutingList(jsonKey: string, type: string, raw: string, trimmed: string): ParsedRoutingValue {
  if (type.includes('PortList')) return { value: trimmed }
  const items = splitParityList(raw)
  return {
    value: items.length > 0 ? items : undefined,
    clearDomains: jsonKey === 'domain',
    clearDomain: jsonKey === 'domains',
  }
}

export function parseRoutingRuleFieldValue(jsonKey: string, field: XrayGeneratedFormField, raw: string): ParsedRoutingValue {
  const trimmed = raw.trim()
  if (!trimmed) return { value: undefined }
  const mode = inferParityFieldMode(field)
  if (mode === 'json') return { value: parsePrunedParityJson(trimmed) }
  if (mode === 'stringList') return parseRoutingList(jsonKey, field.type, raw, trimmed)
  return { value: parseParityScalar(field.type, trimmed) }
}

function routingSelectorToString(value: RoutingBalancer['selector'], mode: ParityFieldMode): string {
  if (mode === 'stringList') return (value ?? []).join('\n')
  return Array.isArray(value) ? value.join('\n') : String(value ?? '')
}

export function routingBalancerFieldToString(balancer: RoutingBalancer, jsonKey: string, field: XrayGeneratedFormField): string {
  const mode = inferParityFieldMode(field)
  if (jsonKey === 'tag') return balancer.tag
  if (jsonKey === 'fallbackTag') return balancer.fallbackTag ?? ''
  if (jsonKey === 'selector') return routingSelectorToString(balancer.selector, mode)
  const value = (balancer as Record<string, unknown>)[jsonKey]
  if (value == null) return ''
  return mode === 'json' ? jsonEditorText(value) : String(value)
}

/** TLS `curvePreferences` / ECDHE — only these values are valid in Xray JSON (see Xray TLS docs). */
export const TLS_CURVE_PREFERENCE_OPTIONS = ['CurveP256', 'CurveP384', 'CurveP521', 'X25519', 'X25519MLKEM768', 'SecP256r1MLKEM768', 'SecP384r1MLKEM1024'] as const

function normParityFieldKey(field: XrayGeneratedFormField): string {
  return String(field.json ?? field.go ?? '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase()
}

/** Xray `verifyPeerCertByName` is a comma-separated string; the kit may also see a legacy array. */
export function coerceVerifyPeerCertByNameList(value: unknown): string[] | undefined {
  if (value == null) return undefined
  if (typeof value === 'string') {
    const parts = value.split(/[\n,]+/).map(item => item.trim()).filter(Boolean)
    return parts.length > 0 ? parts : undefined
  }
  if (Array.isArray(value)) {
    const parts = value.map(item => String(item ?? '').trim()).filter(Boolean)
    return parts.length > 0 ? parts : undefined
  }
  return undefined
}

export function stringifyVerifyPeerCertByName(value: unknown): string | undefined {
  const parts = coerceVerifyPeerCertByNameList(value)
  return parts && parts.length > 0 ? parts.join(',') : undefined
}

function isVlessReverseField(field: XrayGeneratedFormField): boolean {
  return normParityFieldKey(field) === 'reverse' && field.type.replace(/^\*+/, '') === 'VLessReverseConfig'
}

/** Keep only supported curve names; order is not preserved (caller may re-order). */
export function filterTlsCurvePreferenceStrings(values: readonly string[]): string[] {
  const allowed = new Set<string>(TLS_CURVE_PREFERENCE_OPTIONS as readonly string[])
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of values) {
    const v = String(raw).trim()
    if (!v || seen.has(v)) continue
    if (!allowed.has(v)) continue
    seen.add(v)
    out.push(v)
  }
  return out
}

function jsonEditorText(value: unknown): string {
  if (typeof value === 'string') return value
  if (isEmptyPlainObject(value)) return ''
  return JSON.stringify(value, null, 2)
}

function vlessReverseTag(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const tag = (value as Record<string, unknown>).tag
  return typeof tag === 'string' ? tag : undefined
}

export function outboundSettingToString(value: unknown, field: XrayGeneratedFormField): string {
  if (isVlessReverseField(field)) {
    const tag = vlessReverseTag(value)
    if (tag !== undefined) return tag
  }
  if (normParityFieldKey(field) === 'verifypeercertbyname') return stringifyVerifyPeerCertByName(value) ?? ''
  if (value == null) return ''
  const mode = inferParityFieldMode(field)
  if (mode === 'json') return jsonEditorText(value)
  if (mode === 'stringList') return Array.isArray(value) ? value.map(String).join('\n') : String(value)
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function parseVlessReverseValue(trimmed: string): unknown {
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return deepPruneEmptyJsonObjects(parsed)
  } catch {
    // Plain text is a reverse outbound tag.
  }
  return { tag: trimmed }
}

function parseOutboundParityList(field: XrayGeneratedFormField, raw: string): string[] | undefined {
  const items = splitParityList(raw)
  const values = normParityFieldKey(field) === 'curvepreferences' ? filterTlsCurvePreferenceStrings(items) : items
  return values.length > 0 ? values : undefined
}

export function parseOutboundSettingValue(field: XrayGeneratedFormField, raw: string): unknown {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (isVlessReverseField(field)) return parseVlessReverseValue(trimmed)
  if (normParityFieldKey(field) === 'verifypeercertbyname') return stringifyVerifyPeerCertByName(raw)
  const mode = inferParityFieldMode(field)
  if (mode === 'json') return parsePrunedParityJson(trimmed)
  if (mode === 'stringList') return parseOutboundParityList(field, raw)
  return parseParityScalar(field.type, trimmed)
}
