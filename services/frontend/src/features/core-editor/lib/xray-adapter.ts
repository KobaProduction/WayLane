import { DEFAULT_XRAY_CORE_CONFIG } from '@/entities/core-config'
import { buildXrayConfig, importXrayConfig, normalizeProfile } from '@waylane/xray-config-kit'
import type { Issue, JsonValue, Profile } from '@waylane/xray-config-kit'
import type { CoreKitValidationIssue } from '@waylane/core-kit'
import { validateCoreConfig } from '@waylane/core-kit'
import { filterCoreKitIssuesHidingInboundClients } from './inbound-clients-issue-filter'
import { sanitizeProfileInbounds } from './sanitize-inbound'

/** Bindings returned by the protected Backend API, not inferred from user-editable Xray JSON. */
export type ManagedCorePresetBinding = {
  kind: 'reality' | 'vless' | 'routing'
  inbound_tag: string
  preset_id: string
}

// A syntactically valid *test-only* X25519 key. Never send it to Backend or store it in Core JSON.
const VALIDATION_ONLY_REALITY_KEY = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE'

function isEmptyCompiledConfig(config: unknown): boolean {
  return typeof config === 'object' && config !== null && !Array.isArray(config) && Object.keys(config as object).length === 0
}

function prepareProfileForKit(profile: Profile): Profile {
  return stripHysteriaInboundAuth(stripRealityInboundXverForKit(sanitizeProfileInbounds(normalizeProfile(JSON.parse(JSON.stringify(profile)) as Profile))))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) return true
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return true
  if (Array.isArray(value)) return value.every(isJsonValue)
  if (!isRecord(value)) return false
  return Object.values(value).every(v => v === undefined || isJsonValue(v))
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

function hasManagedBinding(bindings: readonly ManagedCorePresetBinding[], kind: ManagedCorePresetBinding['kind'], tag: string, presetId: unknown): boolean {
  return typeof presetId === 'string' && bindings.some(binding =>
    binding.kind === kind && binding.inbound_tag === tag && binding.preset_id === presetId,
  )
}

/** A managed REALITY preset stores only public fields. The editor's placeholder must not become a persisted private key. */
function omitManagedRealityPlaceholder(config: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(config.inbounds)) return config
  let changed = false
  const inbounds = config.inbounds.map(inbound => {
    const item = asRecord(inbound)
    const stream = asRecord(item?.streamSettings)
    const reality = asRecord(stream?.realitySettings)
    if (!item || !stream || !reality || typeof reality.waylanePresetId !== 'string' || reality.privateKey !== 'YOUR_PRIVATE_KEY') return inbound
    const { privateKey: _placeholder, ...publicReality } = reality
    changed = true
    return { ...item, streamSettings: { ...stream, realitySettings: publicReality } }
  })
  return changed ? { ...config, inbounds } : config
}

/** Resolve references only for verified bindings. Validation supplies a synthetic key, preview reserves a masked field. */
function managedInbound(inbound: unknown, bindings: readonly ManagedCorePresetBinding[], key: string | null): unknown {
  const item = asRecord(inbound)
  if (!item || typeof item.tag !== 'string') return inbound
  let projected = item
  const stream = asRecord(item.streamSettings)
  const reality = asRecord(stream?.realitySettings)
  if (stream?.security === 'reality' && reality && hasManagedBinding(bindings, 'reality', item.tag, reality.waylanePresetId)) {
    const { waylanePresetId: _reference, ...values } = reality
    projected = { ...item, streamSettings: { ...stream, realitySettings: { ...values, privateKey: key } } }
  }
  const settings = asRecord(item.settings)
  if (item.protocol === 'vless' && settings && hasManagedBinding(bindings, 'vless', item.tag, settings.waylanePresetId)) {
    const { waylanePresetId: _reference, ...values } = settings
    projected = { ...projected, settings: values }
  }
  return projected
}

function managedProjection(config: Record<string, unknown>, bindings: readonly ManagedCorePresetBinding[], key: string | null): Record<string, unknown> {
  if (bindings.length === 0) return config
  const originalInbounds = Array.isArray(config.inbounds) ? config.inbounds : undefined
  const inbounds = originalInbounds?.map(inbound => managedInbound(inbound, bindings, key))
  const routing = asRecord(config.routing)
  if (routing && hasManagedBinding(bindings, 'routing', '__routing__', routing.waylanePresetId)) {
    const { waylanePresetId: _reference, ...values } = routing
    return { ...config, ...(inbounds ? { inbounds } : {}), routing: values }
  }
  return inbounds?.some((inbound, index) => !Object.is(inbound, originalInbounds?.[index])) ? { ...config, inbounds } : config
}

export function xrayPreviewDocument(source: Record<string, unknown>, bindings: readonly ManagedCorePresetBinding[]) {
  return managedProjection(source, bindings, null)
}

/** xray-config-kit validates the form's private-key model before compiling JSON. */
function managedValidationProfile(profile: Profile, config: Record<string, unknown>, bindings: readonly ManagedCorePresetBinding[]): Profile {
  const prepared = prepareProfileForKit(profile)
  const rawInbounds = config.inbounds
  if (bindings.length === 0 || !Array.isArray(rawInbounds)) return prepared
  const inbounds = prepared.inbounds.map((inbound, index) => {
    const item = asRecord(rawInbounds[index])
    const reality = asRecord(asRecord(item?.streamSettings)?.realitySettings)
    const security = asRecord((inbound as { security?: unknown }).security)
    if (!item || !reality || security?.type !== 'reality' || typeof inbound.tag !== 'string' ||
        !hasManagedBinding(bindings, 'reality', inbound.tag, reality.waylanePresetId)) return inbound
    return { ...inbound, security: { ...security, privateKey: VALIDATION_ONLY_REALITY_KEY } } as typeof inbound
  })
  return { ...prepared, inbounds }
}

function realityXverValue(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return undefined
  return n
}

function inboundSettingString(rawInbound: unknown, key: string): string | undefined {
  const settings = asRecord(asRecord(rawInbound)?.settings)
  const value = settings?.[key]
  return typeof value === 'string' ? value : undefined
}

function patchVlessInboundEncryptionFromRaw(profile: Profile, raw: unknown): Profile {
  if (!isRecord(raw)) return profile
  const rawInbounds = raw.inbounds
  if (!Array.isArray(rawInbounds)) return profile

  const inbounds = profile.inbounds.map((inbound, index) => {
    if (inbound.protocol !== 'vless') return inbound
    const rawInbound = rawInbounds[index]
    const encryption = inboundSettingString(rawInbound, 'encryption')
    if (encryption === undefined) return inbound
    return { ...inbound, encryption } as typeof inbound
  })

  return { ...profile, inbounds }
}

type ProfileInbound = Profile['inbounds'][number]
type CoreConfig = Record<string, unknown>

function rawInboundRows(raw: unknown): unknown[] | undefined {
  const inbounds = asRecord(raw)?.inbounds
  return Array.isArray(inbounds) ? inbounds : undefined
}

function patchRealityInboundEntry(inbound: ProfileInbound, rawInbound: unknown): ProfileInbound {
  const security = asRecord((inbound as { security?: unknown }).security)
  if (security?.type !== 'reality') return inbound
  const streamSettings = asRecord(asRecord(rawInbound)?.streamSettings)
  const realitySettings = asRecord(streamSettings?.realitySettings)
  const xver = realityXverValue(realitySettings?.xver)
  if (xver === undefined) return inbound
  return { ...inbound, security: { ...security, xver } } as unknown as ProfileInbound
}

function patchRealityInboundXverFromRaw(profile: Profile, raw: unknown): Profile {
  const rows = rawInboundRows(raw)
  if (!rows) return profile
  return { ...profile, inbounds: profile.inbounds.map((inbound, index) => patchRealityInboundEntry(inbound, rows[index])) }
}

function mapProfileInbounds(
  profile: Profile,
  map: (inbound: ProfileInbound, index: number) => ProfileInbound,
): Profile {
  const original = profile.inbounds
  const inbounds = original.map(map)
  return inbounds.some((item, index) => item !== original[index]) ? { ...profile, inbounds } : profile
}

function mapChangedConfigRows(
  config: CoreConfig,
  section: 'inbounds' | 'outbounds',
  map: (value: unknown, index: number) => unknown,
): CoreConfig {
  const original = config[section]
  if (!Array.isArray(original)) return config
  const rows = original.map(map)
  return rows.some((item, index) => !Object.is(item, original[index])) ? { ...config, [section]: rows } : config
}

function preserveInboundStreamEntry(inbound: ProfileInbound, rawInbound: unknown): ProfileInbound {
  if (inbound.protocol === 'unmanaged' || ('transport' in inbound && 'security' in inbound)) return inbound
  const streamSettings = asRecord(rawInbound)?.streamSettings
  if (!isJsonValue(streamSettings)) return inbound
  const value = (inbound as { raw?: unknown }).raw
  const raw = Array.isArray(value) ? value : []
  if (raw.some(entry => isRecord(entry) && entry.path === '/streamSettings')) return inbound
  return { ...inbound, raw: [...raw, { op: 'add', path: '/streamSettings', value: streamSettings }] } as ProfileInbound
}

function preserveInboundStreamSettingsFromRaw(profile: Profile, raw: unknown): Profile {
  const rows = rawInboundRows(raw)
  return rows ? mapProfileInbounds(profile, (inbound, index) => preserveInboundStreamEntry(inbound, rows[index])) : profile
}

function hasKeys(record: Record<string, unknown> | null): record is Record<string, unknown> {
  return record !== null && Object.keys(record).length > 0
}

function preserveInboundSockoptEntry(inbound: ProfileInbound, rawInbound: unknown): ProfileInbound {
  if (inbound.protocol === 'unmanaged' || inbound.protocol === 'tun') return inbound
  const streamSettings = asRecord(asRecord(rawInbound)?.streamSettings)
  const sockopt = asRecord(streamSettings?.sockopt)
  if (!hasKeys(sockopt) || !isJsonValue(sockopt)) return inbound
  const streamAdvanced = asRecord((inbound as { streamAdvanced?: unknown }).streamAdvanced)
  if (hasKeys(asRecord(streamAdvanced?.sockopt))) return inbound
  return {
    ...inbound,
    streamAdvanced: { ...(streamAdvanced ?? {}), sockopt: JSON.parse(JSON.stringify(sockopt)) as JsonValue },
  } as ProfileInbound
}

function preserveInboundSockoptFromRaw(profile: Profile, raw: unknown): Profile {
  const rows = rawInboundRows(raw)
  return rows ? mapProfileInbounds(profile, (inbound, index) => preserveInboundSockoptEntry(inbound, rows[index])) : profile
}

function stripRealityInboundXverForKit(profile: Profile): Profile {
  const inbounds = profile.inbounds.map(inbound => {
    const security = asRecord((inbound as { security?: unknown }).security)
    if (security?.type !== 'reality' || !Object.prototype.hasOwnProperty.call(security, 'xver')) return inbound
    const { xver: _xver, ...restSecurity } = security
    return { ...inbound, security: restSecurity } as unknown as typeof inbound
  })

  return { ...profile, inbounds }
}

function stripHysteriaInboundEntry(inbound: ProfileInbound): ProfileInbound {
  if (inbound.protocol !== 'hysteria') return inbound
  const transport = asRecord((inbound as { transport?: unknown }).transport)
  const nextTransport = transport ? { ...transport } : undefined
  const hadTransportAuth = Boolean(nextTransport && Object.prototype.hasOwnProperty.call(nextTransport, 'auth'))
  if (nextTransport) delete nextTransport.auth
  const value = (inbound as { clients?: unknown }).clients
  const hasClients = Array.isArray(value) && value.length > 0
  if (!hadTransportAuth && !hasClients) return inbound
  return { ...inbound, clients: [], ...(nextTransport ? { transport: nextTransport } : {}) } as ProfileInbound
}

function stripHysteriaInboundAuth(profile: Profile): Profile {
  return mapProfileInbounds(profile, stripHysteriaInboundEntry)
}

function applyVlessInboundEncryptionToCompiledConfig(profile: Profile, config: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(config.inbounds)) return config
  const inbounds = config.inbounds.map((compiledInbound, index) => {
    if (!isRecord(compiledInbound) || compiledInbound.protocol !== 'vless') return compiledInbound
    const profileInbound = profile.inbounds?.[index]
    if (profileInbound?.protocol !== 'vless') return compiledInbound
    const encryption = typeof profileInbound.encryption === 'string' ? profileInbound.encryption : undefined
    if (encryption === undefined) return compiledInbound
    const normalizedEncryption = encryption.trim()
    if (normalizedEncryption === '' || normalizedEncryption === 'none') return compiledInbound
    const settings = isRecord(compiledInbound.settings) ? { ...compiledInbound.settings } : {}
    settings.encryption = encryption
    return { ...compiledInbound, settings }
  })
  return { ...config, inbounds }
}

function nonBlankString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function readRealityExtras(inbound: ProfileInbound | undefined): CoreConfig {
  const security = asRecord((inbound as { security?: unknown } | undefined)?.security)
  if (security?.type !== 'reality') return {}
  const xver = realityXverValue(security.xver)
  const fingerprint = nonBlankString(security.fingerprint)
  const publicKey = nonBlankString(security.publicKey)
  const mldsa65Verify = nonBlankString(security.mldsa65Verify)
  return {
    ...(xver === undefined ? {} : { xver }),
    ...(fingerprint === undefined ? {} : { fingerprint }),
    ...(publicKey === undefined ? {} : { publicKey }),
    ...(mldsa65Verify === undefined ? {} : { mldsa65Verify }),
  }
}

function applyRealityInboundEntry(compiledInbound: unknown, profileInbound: ProfileInbound | undefined): unknown {
  if (!isRecord(compiledInbound)) return compiledInbound
  const extras = readRealityExtras(profileInbound)
  if (!hasKeys(extras)) return compiledInbound
  const streamSettings = { ...asRecord(compiledInbound.streamSettings) }
  streamSettings.realitySettings = { ...asRecord(streamSettings.realitySettings), ...extras }
  return { ...compiledInbound, streamSettings }
}

/**
 * `xray-config-kit`'s `compileRealityServer` drops `xver`, `fingerprint`, `publicKey`, and `mldsa65Verify`.
 * The importer reads these fields, so without re-applying them after compile, edits made in the panel
 * (e.g. picking a uTLS fingerprint) are silently lost on the next round-trip.
 */
function applyRealityInboundExtrasToCompiledConfig(profile: Profile, config: CoreConfig): CoreConfig {
  return mapChangedConfigRows(config, 'inbounds', (compiled, index) => applyRealityInboundEntry(compiled, profile.inbounds?.[index]))
}

const UNMODELED_TOP_LEVEL_KEYS_TO_PRESERVE = ['policy', 'api', 'stats', 'metrics', 'fakeDns', 'observatory', 'burstObservatory', 'reverse', 'transport', 'geodata', 'version'] as const

function preserveUnmodeledTopLevelSections(profile: Profile, raw: unknown): Profile {
  if (!isRecord(raw)) return profile

  const topLevel: Record<string, JsonValue> = { ...(profile.raw?.topLevel ?? {}) }
  let changed = false
  for (const key of UNMODELED_TOP_LEVEL_KEYS_TO_PRESERVE) {
    if (!(key in raw)) continue
    const value = raw[key]
    if (value === undefined || !isJsonValue(value)) continue
    topLevel[key] = value
    changed = true
  }

  if (!changed) return profile
  return {
    ...profile,
    raw: {
      ...(profile.raw ?? {}),
      topLevel,
    },
  } as Profile
}

function applyUnmodeledTopLevelSectionsToCompiledConfig(profile: Profile, config: Record<string, unknown>): Record<string, unknown> {
  const topLevel = profile.raw?.topLevel
  if (!isRecord(topLevel)) return config

  let next: Record<string, unknown> | undefined
  for (const key of UNMODELED_TOP_LEVEL_KEYS_TO_PRESERVE) {
    if (!Object.prototype.hasOwnProperty.call(topLevel, key)) continue
    const value = topLevel[key]
    if (!isJsonValue(value)) continue
    next ??= { ...config }
    next[key] = JSON.parse(JSON.stringify(value)) as JsonValue
  }

  return next ?? config
}

function applyInboundSockoptToCompiledConfig(profile: Profile, config: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(config.inbounds)) return config
  const inbounds = config.inbounds.map((compiledInbound, index) => {
    if (!isRecord(compiledInbound)) return compiledInbound
    const profileInbound = profile.inbounds?.[index] as { streamAdvanced?: { sockopt?: unknown } } | undefined
    const sockopt = profileInbound?.streamAdvanced?.sockopt
    if (!isRecord(sockopt) || Object.keys(sockopt).length === 0) return compiledInbound
    const streamSettings = isRecord(compiledInbound.streamSettings) ? { ...compiledInbound.streamSettings } : {}
    streamSettings.sockopt = sockopt
    return { ...compiledInbound, streamSettings }
  })
  return { ...config, inbounds }
}

function addLegacyFragmentField(settings: CoreConfig, singular: string, plural: string): CoreConfig {
  const current = settings[singular]
  const values = settings[plural]
  return (current == null || current === '') && Array.isArray(values) && values.length > 0
    ? { ...settings, [singular]: values[0] }
    : settings
}

function compatibleFinalmaskFragment(layer: unknown): unknown {
  if (!isRecord(layer) || layer.type !== 'fragment') return layer
  const settings = asRecord(layer.settings)
  if (!settings) return layer
  const next = addLegacyFragmentField(addLegacyFragmentField(settings, 'length', 'lengths'), 'delay', 'delays')
  return next === settings ? layer : { ...layer, settings: next }
}

function addFinalmaskFragmentCompatibility(finalmask: CoreConfig): CoreConfig {
  if (!Array.isArray(finalmask.tcp)) return finalmask
  const original = finalmask.tcp
  const tcp = original.map(compatibleFinalmaskFragment)
  return tcp.some((layer, index) => !Object.is(layer, original[index])) ? { ...finalmask, tcp } : finalmask
}

function normalizeEntryFinalmask(entry: unknown): unknown {
  if (!isRecord(entry)) return entry
  const streamSettings = asRecord(entry.streamSettings)
  const finalmask = asRecord(streamSettings?.finalmask)
  if (!streamSettings || !finalmask) return entry
  const compatible = addFinalmaskFragmentCompatibility(finalmask)
  return compatible === finalmask ? entry : { ...entry, streamSettings: { ...streamSettings, finalmask: compatible } }
}

function applyFinalmaskFragmentCompatibilityToCompiledConfig(config: CoreConfig): CoreConfig {
  let changed = false
  const result = { ...config }
  for (const section of ['inbounds', 'outbounds'] as const) {
    const entries = config[section]
    if (!Array.isArray(entries)) continue
    const next = entries.map(normalizeEntryFinalmask)
    if (next.some((entry, index) => !Object.is(entry, entries[index]))) changed = true
    result[section] = next
  }
  return changed ? result : config
}

function removeOwnSettings(settings: CoreConfig, names: readonly string[]): boolean {
  let changed = false
  for (const name of names) {
    if (!Object.prototype.hasOwnProperty.call(settings, name)) continue
    delete settings[name]
    changed = true
  }
  return changed
}

function migrateHysteriaUdpMasks(stream: CoreConfig, transport: CoreConfig): boolean {
  const transportMasks = Array.isArray(transport.udpmasks) ? transport.udpmasks : undefined
  const streamMasks = Array.isArray(stream.udpmasks) ? stream.udpmasks : undefined
  if (transportMasks) delete transport.udpmasks
  if (streamMasks) delete stream.udpmasks
  const masks = streamMasks ?? transportMasks
  const finalmask = { ...asRecord(stream.finalmask) }
  // Prefer an existing finalmask.udp (password + packetSize, etc.); only migrate legacy udpmasks when absent.
  if (masks?.length && (!Array.isArray(finalmask.udp) || finalmask.udp.length === 0)) {
    stream.finalmask = { ...finalmask, udp: masks }
  }
  return masks !== undefined
}

function clearHysteriaInboundAuth(settings: CoreConfig): boolean {
  const hasClients = Array.isArray(settings.clients) && settings.clients.length > 0
  if (hasClients) settings.clients = []
  const removedAuth = removeOwnSettings(settings, ['auth'])
  return removedAuth || hasClients
}

function normalizeHysteriaCompiledInbound(compiledInbound: unknown): unknown {
  if (!isRecord(compiledInbound)) return compiledInbound
  const originalStream = asRecord(compiledInbound.streamSettings)
  if (originalStream?.network !== 'hysteria') return compiledInbound
  const streamSettings = { ...originalStream }
  const hysteriaSettings = { ...asRecord(streamSettings.hysteriaSettings) }
  const settings = { ...asRecord(compiledInbound.settings) }

  const removedTransportAuth = removeOwnSettings(hysteriaSettings, ['auth', 'ignoreClientBandwidth'])
  const migratedMasks = migrateHysteriaUdpMasks(streamSettings, hysteriaSettings)
  const removedInboundAuth = clearHysteriaInboundAuth(settings)
  if (!removedTransportAuth && !migratedMasks && !removedInboundAuth) return compiledInbound
  streamSettings.hysteriaSettings = hysteriaSettings
  return { ...compiledInbound, settings, streamSettings }
}

function normalizeHysteriaSettingsForCore(config: CoreConfig): CoreConfig {
  return mapChangedConfigRows(config, 'inbounds', normalizeHysteriaCompiledInbound)
}

function applyHysteriaTransportUdpmasksToCompiledConfig(profile: Profile, config: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(config.inbounds)) return config

  let changed = false
  const inbounds = config.inbounds.map((compiledInbound, index) => {
    if (!isRecord(compiledInbound)) return compiledInbound
    const profileInbound = profile.inbounds?.[index]
    const transport = asRecord((profileInbound as { transport?: unknown } | undefined)?.transport)
    const udpmasks = transport?.type === 'hysteria' && Array.isArray(transport.udpmasks) ? transport.udpmasks : undefined
    if (!udpmasks || udpmasks.length === 0) return compiledInbound

    const streamSettings = isRecord(compiledInbound.streamSettings) ? { ...compiledInbound.streamSettings } : {}
    const finalmask = isRecord(streamSettings.finalmask) ? { ...streamSettings.finalmask } : {}
    // Do not clobber finalmask.udp already compiled from streamAdvanced (includes packetSize / other layers).
    if (Array.isArray(finalmask.udp) && finalmask.udp.length > 0) return compiledInbound
    finalmask.udp = udpmasks
    streamSettings.finalmask = finalmask
    changed = true
    return { ...compiledInbound, streamSettings }
  })

  return changed ? { ...config, inbounds } : config
}

const WIREGUARD_INBOUND_STREAM_KEYS = new Set(['sockopt', 'finalmask'])

/**
 * Xray WireGuard inbounds read only sockopt and finalmask from `streamSettings`; the kit also compiles network,
 * security and their settings (and verbatim source may carry stale ws/tls), so keep just those two keys.
 */
function keepWireguardInboundStreamOptions(config: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(config.inbounds)) return config

  let changed = false
  const inbounds = config.inbounds.map(compiledInbound => {
    if (!isRecord(compiledInbound) || compiledInbound.protocol !== 'wireguard' || !isRecord(compiledInbound.streamSettings)) return compiledInbound
    const streamSettings = compiledInbound.streamSettings
    const kept = Object.fromEntries(Object.entries(streamSettings).filter(([key]) => WIREGUARD_INBOUND_STREAM_KEYS.has(key.toLowerCase())))
    if (Object.keys(kept).length === Object.keys(streamSettings).length) return compiledInbound
    changed = true
    const next = { ...compiledInbound }
    if (Object.keys(kept).length > 0) next.streamSettings = kept
    else delete next.streamSettings
    return next
  })

  return changed ? { ...config, inbounds } : config
}

function hasWireguardSettingsPatch(profile: Profile, patches: readonly { path: string }[] | undefined, index: number): boolean {
  const entryPath = `/outbounds/${index}`
  const settingsPath = `${entryPath}/settings`
  return !!(patches?.some(p => p.path === '/settings' || p.path.startsWith('/settings/'))
    || profile.raw?.patches?.some(p => p.path === '/outbounds' || p.path === entryPath ||
      p.path === settingsPath || p.path.startsWith(`${settingsPath}/`)))
}

function patchedWireguardSettings(compiledOutbound: CoreConfig, patched: CoreConfig): CoreConfig {
  const next = { ...compiledOutbound }
  if ('settings' in patched) next.settings = JSON.parse(JSON.stringify(patched.settings))
  else delete next.settings
  return next
}

function applyWireguardOutboundEntry(
  profile: Profile,
  compiled: unknown,
  index: number,
  loadPatchedConfig: () => CoreConfig,
): unknown {
  if (!isRecord(compiled) || compiled.protocol !== 'wireguard' || !isRecord(compiled.settings)) return compiled
  const outbound = profile.outbounds?.[index]
  if (outbound?.protocol !== 'wireguard' || outbound.tag !== compiled.tag) return compiled
  if (hasWireguardSettingsPatch(profile, outbound.raw, index)) {
    const { outbounds } = loadPatchedConfig()
    const patched = Array.isArray(outbounds) ? asRecord(outbounds[index]) : null
    if (patched) return patchedWireguardSettings(compiled, patched)
  }
  const settings = JSON.parse(JSON.stringify(asRecord(outbound.settings) ?? {})) as CoreConfig
  return { ...compiled, settings }
}

/**
 * The kit clones outbound `settings` from the model, but its source merge (`mergeJsonPreservingSource`) then restores
 * source keys it does not know (`kernelMode`, `remoteDNS`, `DNS`) and merges the untagged `peers` by index, so keys,
 * peer fields and peers deleted in the WireGuard outbound editor would come back on save. A WireGuard outbound that
 * matches the model at its index (same protocol and tag) therefore takes the model settings as they are; for an
 * unedited import they equal the source settings. For raw settings patches, compile without the source merge so
 * patches retain precedence and removed settings/peers cannot be restored from the source.
 */
function applyWireguardOutboundSettingsFromProfile(profile: Profile, config: CoreConfig): CoreConfig {
  let patchedConfig: CoreConfig | undefined
  const loadPatchedConfig = () => {
    patchedConfig ??= buildXrayConfig({
      ...profile,
      raw: { ...profile.raw, source: undefined, sourceProfileFingerprint: undefined },
    }, { mode: 'permissive' }).config as CoreConfig
    return patchedConfig
  }
  return mapChangedConfigRows(config, 'outbounds', (compiled, index) => applyWireguardOutboundEntry(profile, compiled, index, loadPatchedConfig))
}

/**
 * Issues from {@link buildXrayConfig} in strict mode when the profile does not compile (schema / semantic / unsafe patches, …).
 */
export function getXrayStrictCompileBlockers(profile: Profile, bindings: readonly ManagedCorePresetBinding[] = [], persisted?: Record<string, unknown>): Issue[] {
  const { config, issues } = buildXrayConfig(managedValidationProfile(profile, persisted ?? profileToPersistedConfig(profile), bindings), { mode: 'strict' })
  if (!isEmptyCompiledConfig(config)) return []
  const errors = issues.filter(i => i.severity === 'error')
  return errors.length > 0 ? errors : issues
}

export type XrayPersistValidationResult = { ok: true; config: Record<string, unknown> } | { ok: false; strictBlockers: Issue[]; coreKitIssues: CoreKitValidationIssue[] }

export function importRawToProfile(raw: unknown): { profile: Profile; issues: Issue[] } {
  const imported = importXrayConfig(raw)
  const normalized = sanitizeProfileInbounds(normalizeProfile(imported.profile))
  const withVlessEncryption = patchVlessInboundEncryptionFromRaw(normalized, raw)
  const withRealityXver = patchRealityInboundXverFromRaw(withVlessEncryption, raw)
  const withInboundSockopt = preserveInboundSockoptFromRaw(withRealityXver, raw)
  const withInboundStreamSettings = preserveInboundStreamSettingsFromRaw(withInboundSockopt, raw)
  const profile = stripHysteriaInboundAuth(
    preserveUnmodeledTopLevelSections(
      withInboundStreamSettings,
      raw,
    ),
  )

  return { profile, issues: [...imported.issues] }
}

export function profileToPersistedConfig(profile: Profile): Record<string, unknown> {
  const prepared = prepareProfileForKit(profile)
  const { config } = buildXrayConfig(prepared, { mode: 'permissive' })
  const result = normalizeHysteriaSettingsForCore(
    applyHysteriaTransportUdpmasksToCompiledConfig(
      prepared,
      applyRealityInboundExtrasToCompiledConfig(profile, applyVlessInboundEncryptionToCompiledConfig(prepared, applyInboundSockoptToCompiledConfig(prepared, config as Record<string, unknown>))),
    ),
  )

  const withTopLevel = applyFinalmaskFragmentCompatibilityToCompiledConfig(applyUnmodeledTopLevelSectionsToCompiledConfig(prepared, result))
  return omitManagedRealityPlaceholder(keepWireguardInboundStreamOptions(applyWireguardOutboundSettingsFromProfile(prepared, withTopLevel)))
}

export function validateProfileForSave(profile: Profile, bindings: readonly ManagedCorePresetBinding[] = []) {
  const config = profileToPersistedConfig(profile)
  return validateCoreConfig('xray', managedProjection(config, bindings, VALIDATION_ONLY_REALITY_KEY))
}

/**
 * Persist validation: strict-mode Xray compile blockers from xray-config-kit plus core-kit checks on permissive JSON
 * (inbound clients noise filtered out). Warnings and info-level issues do not block save.
 */
export function validateProfileForPersist(profile: Profile, bindings: readonly ManagedCorePresetBinding[] = []): XrayPersistValidationResult {
  const config = profileToPersistedConfig(profile)
  const strictBlockers = getXrayStrictCompileBlockers(profile, bindings, config)
  const r = validateCoreConfig('xray', managedProjection(config, bindings, VALIDATION_ONLY_REALITY_KEY))
  const coreKitIssues = r.ok ? [] : filterCoreKitIssuesHidingInboundClients([...r.issues])

  const blockingStrict = strictBlockers.filter(i => i.severity !== 'warning' && i.severity !== 'info')
  const blockingCoreKit = coreKitIssues.filter(i => i.severity !== 'warning' && i.severity !== 'info')

  if (blockingStrict.length > 0 || blockingCoreKit.length > 0) {
    return { ok: false, strictBlockers: blockingStrict, coreKitIssues: blockingCoreKit }
  }
  return { ok: true, config }
}

export function createNewXrayProfile(): Profile {
  const { profile } = importRawToProfile(DEFAULT_XRAY_CORE_CONFIG)
  return profile
}
