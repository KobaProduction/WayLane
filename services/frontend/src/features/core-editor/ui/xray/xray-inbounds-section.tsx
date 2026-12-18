import { StringArrayPopoverInput } from '@/shared/ui/string-array-popover-input'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { LoaderButton } from '@/shared/ui/loader-button'
import { PasswordInput } from '@/shared/ui/password-input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Separator } from '@/shared/ui/separator'
import { Switch } from '@/shared/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { Textarea } from '@/shared/ui/textarea'
import { CoreEditorDataTable } from '../shared/core-editor-data-table'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { CoreTlsResourceList } from '../shared/core-tls-resource-catalog'
import { useCoreTlsResourceCatalog } from '../../model/use-core-tls-resource-catalog'
import { TcpHeaderObfuscationForm } from '../shared/tcp-header-obfuscation-form'
import { VlessAdvancedGenerationModal } from '../shared/vless-advanced-generation-modal'
import { isBooleanParityField, isJsonRawMessageField } from '../../lib/xray-parity-field'
import { transportParityFieldLabel, XrayParityFormControl } from '../shared/xray-parity-form-control'
import { XrayStreamFinalmaskInboundAccordion } from '@/entities/core-config'
import { XrayStreamSockoptInboundAccordion } from '../shared/xray-stream-sockopt-editor'
import { replaceInboundSockopt } from '../../lib/xray-stream-sockopt'
import { InboundFallbacksEditor } from './inbound-fallbacks-editor'
import { HysteriaInboundSettings } from './hysteria-inbound-settings'
import { XhttpInboundSettings } from './xhttp-inbound-settings'
import { InboundSniffingFields } from './inbound-sniffing-fields'
import { MasqueSettingsFields } from './masque-settings-fields'
import { RealityScanDialog } from './reality-scan-dialog'
import { RealityPresetModeSelector } from './reality-preset-mode-selector'
import { FieldMessages } from './stream-form-inputs'
import { guardStreamFormsCommit } from './stream-form-validity'
import { WireguardInboundFields } from './wireguard-inbound-fields'
import { XdriveSettingsFields } from './xdrive-settings-fields'
import { useSectionHeaderAddPulseEffect, type SectionHeaderAddPulse } from '../../model/use-section-header-add-pulse'
import { useXrayPersistModifyGuard } from '../../model/use-xray-persist-modify-guard'
import { commitEditedInbound, commitNewInbound, replaceProfileInbound } from '../../model/xray-inbound-commit'
import {
  createInboundDialogSchema,
  INBOUND_FORM_FIELD_SEC_MLDSA65_SEED,
  INBOUND_FORM_FIELD_SEC_MLDSA65_VERIFY,
  realityInboundZodTriggerFieldNames,
  WIREGUARD_INBOUND_FORM_FIELDS,
} from '../../lib/inbound-dialog-schema'
import {
  getInboundSecuritySelectOptions,
  getInboundTransportSelectOptions,
  inboundTransportHasDedicatedForm,
} from '../../lib/inbound-form-options'
import { profileDuplicateTagMessage, profileTagHasDuplicateUsage } from '../../lib/profile-tag-uniqueness'
import { remapIndexAfterArrayMove } from '../../lib/remap-index-after-move'
import { normalizeTunnelNetworkForKit } from '../../lib/sanitize-inbound'
import { streamFieldIssuesForInbound, type StreamFieldIssue } from '../../lib/stream-form-fields'
import {
  classifyWireguardAddresses,
  parseWireguardInboundPort,
  wireguardInboundAddresses,
  wireguardInboundFormTexts,
} from '../../lib/wireguard-xray-fields'
import { vlessFlowSelectValues, vlessVisionFlowHintShown, withXdriveInboundFlowIssue } from '../../lib/xdrive-fields'
import { coerceVerifyPeerCertByNameList, inferParityFieldMode, outboundSettingToString, parseOutboundSettingValue, stringifyJsonFormRecord } from '../../lib/xray-parity-value'
import { useCoreEditorStore } from '../../model/core-editor-store'
import { selectCoreEditorHasActualChanges } from '../../lib/core-editor-change-state'
import { profileToPersistedConfig } from '../../lib/xray-adapter'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { cn } from '@/shared/lib/utils'
import {
  buildVlessGenerationOptionsFromInboundForm,
  canGenerateShadowsocksPassword,
  createDefaultVlessOptions,
  generateMldsa65Keys,
  generateRealityKeyPair,
  generateRealityShortId,
  generateShadowsocksPassword,
  generateVlessEncryption,
  parseVlessEncryptionMethodTokenFromString,
  VLESS_ENCRYPTION_METHODS,
  vlessInboundEncryptionMethodForForm,
  vlessInboundEncryptionRawForForm,
  type VlessBuilderOptions,
} from '@/entities/core-config'
import { mldsa65PairMatches, validateMldsa65Seed, validateMldsa65Verify } from '@/entities/core-config'
import { isPlainRecord } from '@/shared/lib/is-plain-record'
import { hasUserPassAccountsProtocol, isHttpInboundProtocol, isMixedLikeInboundProtocol,
  isWireguardInboundProtocol, stripHysteriaInboundAuth } from '../../lib/xray-inbound-defaults'
import {
  applyInboundTransportPatch,
  applyPartialInbound,
  buildHysteriaInboundPatch,
  mergeTlsEchPatch,
  replaceInboundFinalmask,
  shouldPersistInboundListen,
  type HysteriaServerPatch,
  type TlsEchFormPatch,
} from '../../lib/xray-inbound-draft'
import {
  buildInboundFormSnapshot,
  CORE_EDITOR_SHADOWSOCKS_ENCRYPTION_METHODS,
  REALITY_XVER_FIELD,
  getInboundSecurityFieldDefinition,
  getInboundSecurityFieldOrder,
  getInboundSecurityRecord,
  getInboundTransportRecord,
  isDisallowedShadowsocksMethod,
  listenAddressForForm,
  securityFieldName,
  shadowsocksMethodFormValue,
  shadowsocksNetworkFormValue,
  shadowsocksPasswordFormValue,
  transportFieldName,
  vlessInboundFlowForForm,
  type InboundDialogFormValues,
  type InboundFormCapabilities,
} from '../../lib/xray-inbound-form-projection'
import {
  buildTunnelInboundPatch,
  isTunnelInboundProtocol,
  readTunnelPortMapRowsFromInbound,
  tunnelAddressForForm,
  tunnelFollowRedirectForForm,
  tunnelNetworkSelectValue,
  tunnelTargetPortForForm,
  type TunnelPatchFields,
} from '../../lib/xray-inbound-tunnel'
import {
  rebuildInboundProtocol,
  rebuildInboundSecurity,
  rebuildInboundTransport,
  type EditableInboundSecurity,
  type InboundCommitFields,
} from '../../lib/xray-inbound-transitions'
import {
  buildXhttpMetadataPatch,
  getTransportMetaValue,
  getXhttpExtraRecord,
  migrateInboundXhttpRootMetadata,
  normalizeTransportMetaKey,
  readInboundTransportField,
  resolveTransportMetaKey,
  xhttpDefaultPaddingBytes,
} from '../../lib/xray-inbound-xhttp'
import { arrayMove } from '@dnd-kit/sortable'
import { zodResolver } from '@hookform/resolvers/zod'
import type { Fallback, Inbound, InboundPort, Profile, Security, ShadowsocksMethod, Transport, XrayGeneratedFormField } from '@waylane/xray-config-kit'
import { createDefaultInbound, getInboundFieldVisibility, getInboundFormCapabilities } from '@waylane/xray-config-kit'
import type { ColumnDef } from '@tanstack/react-table'
import type { TFunction } from 'i18next'
import { Cable, Copy, Dices, KeyRound, Pencil, Plus, Shield, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useForm, type ControllerFieldState, type ControllerRenderProps, type Resolver } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

function removeInbound(profile: Profile, index: number): Profile {
  return { ...profile, inbounds: profile.inbounds.filter((_: Inbound, i: number) => i !== index) }
}

/** Inbound TLS booleans: shown in a 2-column grid after fallback rules (see xray-config-kit `securityFieldOrderByType.tls`). */
const INBOUND_TLS_BOOLEAN_GRID_KEYS = new Set<string>(['allowInsecure', 'enableSessionResumption', 'disableSystemRoot', 'rejectUnknownSni'])

/** Matches outbound DNS-rules / fallback sub-accordion chrome. */
const INBOUND_SECURITY_SUBACCORDION_ITEM_CLASS = 'rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline'
const INBOUND_SECURITY_ACTION_GRID_ITEM_CLASS = 'flex w-full min-w-0 self-end'

/** Plain English only — Xray REALITY / TLS / ECH field hints (not i18n). */
const INBOUND_SECURITY_PARITY_PLACEHOLDER: Readonly<Record<string, string>> = {
  dest: 'host:port for REALITY handshake target (e.g. www.microsoft.com:443)',
  serverName: 'TLS SNI (e.g. www.example.com)',
  serverNames: 'One allowed SNI per line',
  privateKey: 'REALITY X25519 private key (base64)',
  publicKey: 'REALITY X25519 public key (base64)',
  shortId: '8 hex chars (optional shortId)',
  shortIds: 'One 8-hex shortId per line',
  fingerprint: 'uTLS fingerprint: chrome, firefox, safari, ios, …',
  spiderX: 'First HTTP request path (often /)',
  minClientVer: 'Minimum Xray-core version string (e.g. 25.9.11)',
  maxTimeDiff: 'Max client time skew in ms (0 = do not check)',
  xver: 'REALITY xver: 0 or 1',
  mldsa65Seed: 'ML-DSA-65 seed (PQ REALITY)',
  mldsa65Verify: 'ML-DSA-65 verify public key',
  pinnedPeerCertificateChainSha256: 'SHA256 fingerprints of peer cert chain (base64, one per line)',
  verifyPeerCertByName: 'Certificate SAN/CN names to verify (comma-separated)',
  verifyPeerCertInNames: 'Certificate SAN/CN names to verify (comma-separated)',
  echServerKeys: 'ECH server keys (PEM or base64 per Xray)',
  echConfigList: 'ECH ECHConfigList (base64)',
}

function inboundSecurityParityPlaceholder(jsonKey: string): string | undefined {
  return INBOUND_SECURITY_PARITY_PLACEHOLDER[jsonKey]
}

/** Plain English — common stream settings with VLESS + TLS/REALITY / Vision. */
const INBOUND_TRANSPORT_PARITY_PLACEHOLDER: Readonly<Record<string, string>> = {
  host: 'Host header / WS Host (e.g. cdn.example.com)',
  path: 'Path (e.g. /vless or /ws)',
  serviceName: 'gRPC serviceName',
  authority: 'HTTP/2 :authority (optional)',
  method: 'GET or POST (WS / H2)',
  seed: 'KCP seed string',
  header: 'TCP HTTP obfuscation header JSON (per Xray)',
}

function inboundTransportParityPlaceholder(jsonKey: string): string | undefined {
  return INBOUND_TRANSPORT_PARITY_PLACEHOLDER[jsonKey]
}

/** Reality UI: show Mldsa65Verify, then Mldsa65Seed, then SpiderX (was SpiderX, Mldsa65Seed, Mldsa65Verify). */
function reorderRealitySecurityFieldOrder(order: readonly string[]): string[] {
  const spider = 'spiderX'
  const seed = 'mldsa65Seed'
  const verify = 'mldsa65Verify'
  const iSp = order.indexOf(spider)
  const iSe = order.indexOf(seed)
  const iVe = order.indexOf(verify)
  if (iSp === -1 || iSe === -1 || iVe === -1) return [...order]
  const next = order.filter(k => k !== spider && k !== seed && k !== verify)
  const insertAt = Math.min(iSp, iSe, iVe)
  next.splice(insertAt, 0, verify, seed, spider)
  return next
}

const VLESS_INBOUND_FLOW_VALUES = ['xtls-rprx-vision'] as const

/** TLS/REALITY on inbound, else form `security` (Flow sits above inbound.security in the grid until moved). */
function effectiveSecurityTypeForVlessInboundFlow(inbound: Inbound | undefined, formSecurity: unknown): string {
  if (inbound && 'security' in inbound && inbound.security && typeof inbound.security === 'object') {
    const ibType = String((inbound.security as { type?: unknown }).type ?? '')
      .trim()
      .toLowerCase()
    if (ibType === 'tls' || ibType === 'reality') return ibType
  }
  const f = typeof formSecurity === 'string' ? formSecurity.trim().toLowerCase() : ''
  if (f === 'tls' || f === 'reality' || f === 'none') return f || 'none'
  return 'none'
}

function effectiveTransportTypeForVlessInboundFlow(inbound: Inbound | undefined): string {
  if (!inbound || !('transport' in inbound) || !inbound.transport) return 'tcp'
  return (
    String((inbound.transport as { type?: unknown }).type ?? 'tcp')
      .trim()
      .toLowerCase() || 'tcp'
  )
}

function vlessInboundEncryptionEnabled(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  const v = raw.trim().toLowerCase()
  return v !== '' && v !== 'none'
}

function vlessInboundFlowAllowed(input: { securityType: string | undefined; transportType: string | undefined; encryption: unknown }): boolean {
  if (vlessInboundEncryptionEnabled(input.encryption)) return true
  const security = String(input.securityType ?? 'none')
    .trim()
    .toLowerCase()
  const transport =
    String(input.transportType ?? 'tcp')
      .trim()
      .toLowerCase() || 'tcp'
  if (transport === 'tcp') return security === 'tls' || security === 'reality'
  return transport === 'xhttp' && security === 'tls'
}

function vlessInboundFlowIncompatible(input: { securityType: string | undefined; transportType: string | undefined; encryption: unknown; flow: string | undefined }): boolean {
  const flow = String(input.flow ?? '').trim()
  if (!flow) return false
  if (!(VLESS_INBOUND_FLOW_VALUES as readonly string[]).includes(flow)) return true
  return !vlessInboundFlowAllowed(input)
}

interface TlsCertificateUiItem {
  mode: 'path' | 'content'
  certificateFile: string
  keyFile: string
  certificate: string
  key: string
  ocspStapling: string
  /** WayLane / Xray: cert material stays on the node; control plane skips loading for SNI. */
  serveOnNode: boolean
}

const DEFAULT_ECH_SERVER_KEY = 'ACB5YddkGL+db6EvQ8s7E9Z5mb/hwVtBNeRRUHVv88yNHwBT/g0ATwAAIAAgSmNiGX1uHfFDZp8dardrjx4/XiNC3V1lQWLwQBARhGwAJAABAAEAAQACAAEAAwACAAEAAgACAAIAAwADAAEAAwACAAMAAwAAAAA='
const DEFAULT_ECH_CONFIG = 'AFP+DQBPAAAgACBKY2IZfW4d8UNmnx1qt2uPHj9eI0LdXWVBYvBAEBGEbAAkAAEAAQABAAIAAQADAAIAAQACAAIAAgADAAMAAQADAAIAAwADAAAAAA=='

function mutateBase64Seed(seed: string): string {
  try {
    const binary = atob(seed)
    const bytes = Uint8Array.from(binary, c => c.charCodeAt(0))
    if (bytes.length === 0) return seed
    const mutationCount = Math.max(1, Math.floor(bytes.length / 16))
    for (let i = 0; i < mutationCount; i += 1) {
      const idx = Math.floor(Math.random() * bytes.length)
      bytes[idx] = (bytes[idx] + 1 + Math.floor(Math.random() * 255)) % 256
    }
    let out = ''
    for (const b of bytes) out += String.fromCharCode(b)
    return btoa(out)
  } catch {
    return seed
  }
}

function textFromCertificateContent(value: unknown): string {
  if (Array.isArray(value)) return value.map(part => String(part)).join('\n')
  return typeof value === 'string' ? value : ''
}

function certificateFieldsForUi(item: Record<string, unknown>): TlsCertificateUiItem {
  const certificate = textFromCertificateContent(item.certificate)
  const key = textFromCertificateContent(item.key)
  const hasContent = ['certificate', 'key'].some(name => Object.prototype.hasOwnProperty.call(item, name))
  return {
    mode: hasContent || certificate || key ? 'content' : 'path',
    certificateFile: typeof item.certificateFile === 'string' ? item.certificateFile : '',
    keyFile: typeof item.keyFile === 'string' ? item.keyFile : '',
    certificate,
    key,
    ocspStapling: item.ocspStapling == null ? '' : String(item.ocspStapling),
    serveOnNode: item.serveOnNode === true,
  }
}

function tlsCertificatesForUi(value: unknown): TlsCertificateUiItem[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object')).map(certificateFieldsForUi)
}

function isTcpHttpObfuscationEnabled(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') return false
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
    const record = parsed as Record<string, unknown>
    return record.type === 'http'
  } catch {
    return false
  }
}

function formatInboundPort(ib: Inbound): string {
  if (!('port' in ib) || ib.port === undefined) return '—'
  return typeof ib.port === 'object' ? JSON.stringify(ib.port) : String(ib.port)
}

function inboundSearchHaystack(ib: Inbound): string {
  const proto = ib.protocol === 'dokodemo-door' ? `${ib.protocol} tunnel` : ib.protocol === 'tunnel' ? `${ib.protocol} dokodemo-door` : ib.protocol
  return [ib.tag, proto, formatInboundPort(ib)].join(' ')
}

/** Tunnel inbound (formerly `dokodemo-door`). */
function userPassAccountsForUi(inbound: Inbound): Array<{ user: string; pass: string }> {
  if (!hasUserPassAccountsProtocol(inbound.protocol)) return []
  const raw = (inbound as { accounts?: unknown }).accounts
  if (!Array.isArray(raw)) return []
  return raw
    .map(item => (item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : null))
    .filter((item): item is Record<string, unknown> => item !== null)
    .map(item => ({
      user: typeof item.user === 'string' ? item.user : '',
      pass: typeof item.pass === 'string' ? item.pass : '',
    }))
}

function generateMixedAccountUsername(length: number = 10): string {
  const charset = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let out = ''
  for (let i = 0; i < length; i += 1) {
    out += charset[getRandomInt(charset.length)]
  }
  return out
}

function generateMixedAccountCredentials(): { user: string; pass: string } {
  return {
    user: generateMixedAccountUsername(10),
    pass: generatePassword(10),
  }
}

const INBOUND_PROTOCOL_PREFERRED_ORDER: readonly string[] = ['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria', 'masque', 'mixed', 'tunnel', 'socks', 'http', 'tun']

function sortInboundProtocolsForUi(protocols: readonly string[]): string[] {
  const preferredSet = new Set(INBOUND_PROTOCOL_PREFERRED_ORDER)
  const preferred = INBOUND_PROTOCOL_PREFERRED_ORDER.filter(p => protocols.includes(p))
  const others = protocols.filter(p => !preferredSet.has(p))
  return [...preferred, ...others]
}

function stringListFromUnknown(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map(item => String(item).trim()).filter(Boolean)
}

function formatInboundProtocolForUi(protocol: string, tt: TFunction): string {
  if (protocol === 'dokodemo-door') return tt('coreEditor.inbound.protocolDokodemoDoor', { defaultValue: 'dokodemo-door (legacy)' })
  return protocol
}

function cloneInbound(inbound: Inbound): Inbound {
  return JSON.parse(JSON.stringify(inbound)) as Inbound
}

function uniqueCopiedInboundTag(profile: Profile, sourceTag: string): string {
  const base = String(sourceTag ?? '').trim() || 'inbound'
  const stem = /-copy(?:-\d+)?$/i.test(base) ? base.replace(/-\d+$/i, '') : `${base}-copy`
  if (!profileTagHasDuplicateUsage(profile, stem)) return stem
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${stem}-${n}`
    if (!profileTagHasDuplicateUsage(profile, candidate)) return candidate
  }
  return `${stem}-${Date.now()}`
}

function buildDuplicatedInbound(profile: Profile, source: Inbound): Inbound {
  const cloned = cloneInbound(source) as Record<string, unknown>
  cloned.tag = uniqueCopiedInboundTag(profile, String(source.tag ?? ''))
  if (typeof cloned.port === 'number') {
    cloned.port = randomInboundPort(profile)
  }
  return cloned as Inbound
}

function getRandomInt(max: number): number {
  const array = new Uint32Array(1)
  window.crypto.getRandomValues(array)
  return array[0] % max
}

const RANDOM_INBOUND_PORT_MIN = 10000
const RANDOM_INBOUND_PORT_MAX = 65535

function randomInboundPort(profile: Profile | null): number {
  const usedPorts = new Set<number>()
  for (const inbound of profile?.inbounds ?? []) {
    if (!('port' in inbound) || typeof inbound.port !== 'number') continue
    usedPorts.add(inbound.port)
  }

  const range = RANDOM_INBOUND_PORT_MAX - RANDOM_INBOUND_PORT_MIN + 1
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const port = RANDOM_INBOUND_PORT_MIN + getRandomInt(range)
    if (!usedPorts.has(port)) return port
  }
  return RANDOM_INBOUND_PORT_MIN + getRandomInt(range)
}

function generatePassword(length: number = 24): string {
  const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  const numbers = '0123456789'
  const special = '_'
  let password = special

  for (let i = 1; i < length; i++) {
    const charSet = getRandomInt(10) < 7 ? letters : numbers
    const randomIndex = getRandomInt(charSet.length)
    password += charSet[randomIndex]
  }

  const arr = password.split('')
  for (let i = arr.length - 1; i > 0; i--) {
    const j = getRandomInt(i + 1)
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr.join('')
}

function syncVlessFieldsFromInboundForm(form: { setValue: (n: string, v: string) => void }, row: Inbound) {
  if (row.protocol !== 'vless') return
  form.setValue('encryption', vlessInboundEncryptionRawForForm(row as { protocol: string; encryption?: string }) || 'none')
  form.setValue('vlessEncryptionMethod', vlessInboundEncryptionMethodForForm(row as { protocol: string; encryption?: string }))
  form.setValue('decryption', 'decryption' in row ? (row.decryption ?? '') : '')
  form.setValue('vlessFlow', vlessInboundFlowForForm(row))
}

/** Grid for tunnel `portMap` editor rows (index, local port, remote target, actions). */
const TUNNEL_PORT_MAP_ROW_GRID = 'sm:grid sm:grid-cols-[2.5rem_minmax(6rem,8.5rem)_minmax(0,1fr)_2.5rem] sm:items-center sm:gap-x-2'

type DialogMode = 'add' | 'edit'
interface XrayInboundsSectionProps {
  headerAddPulse?: SectionHeaderAddPulse
  headerAddEpoch?: number
}

type InboundForm = ReturnType<typeof useForm<InboundDialogFormValues>>

function readInboundWireguardFields(form: InboundForm) {
  return { mtu: form.getValues('wgMtu') ?? '', reserved: form.getValues('wgReserved') ?? '' }
}

function readInboundCommitFields(form: InboundForm): InboundCommitFields {
  const values = form.getValues()
  return {
    security: values.security,
    transport: values.transport as Transport['type'] | undefined,
    wireguard: readInboundWireguardFields(form),
    vless: { encryption: values.encryption ?? '', decryption: values.decryption ?? '', flow: values.vlessFlow ?? '' },
  }
}

function realityCommitFieldNames(form: InboundForm): readonly string[] {
  return form.getValues('security') === 'reality' ? realityInboundZodTriggerFieldNames() : []
}

function inboundProtocolCommitFields(protocol: Inbound['protocol']): string[] {
  if (protocol === 'tun') return ['protocol', 'tag', 'tunName', 'tunMtu']
  if (protocol === 'wireguard') return ['protocol', 'tag', 'port', ...WIREGUARD_INBOUND_FORM_FIELDS]
  return ['protocol', 'tag', 'port']
}

function inboundCreateFieldNames(inbound: Inbound, form: InboundForm): string[] {
  return [
    ...inboundProtocolCommitFields(inbound.protocol),
    ...realityCommitFieldNames(form),
    ...(isTunnelInboundProtocol(inbound.protocol) ? ['tunnelRewriteAddress', 'tunnelRewritePort'] : []),
  ]
}

async function triggerInboundEditFields(
  inbound: Inbound, form: InboundForm, checkPair: () => Promise<boolean>,
): Promise<boolean> {
  const focus = { shouldFocus: true }
  if (inbound.protocol !== 'unmanaged' && 'transport' in inbound && 'security' in inbound && inbound.protocol !== 'wireguard') {
    const fields = ['protocol', 'tag', 'port', ...realityCommitFieldNames(form)]
    return (await form.trigger(fields, focus)) && (await checkPair())
  }
  if (inbound.protocol !== 'unmanaged' && isTunnelInboundProtocol(inbound.protocol)) {
    return form.trigger(['protocol', 'tag', 'port', 'tunnelRewriteAddress', 'tunnelRewritePort'], focus)
  }
  if (inbound.protocol === 'tun' || inbound.protocol === 'wireguard') {
    return form.trigger(inboundProtocolCommitFields(inbound.protocol), focus)
  }
  return true
}

function realityShortIdParts(raw: string, def: XrayGeneratedFormField | undefined): string[] {
  if (def && inferParityFieldMode(def) === 'stringList') {
    const parsed = parseOutboundSettingValue(def, raw)
    if (Array.isArray(parsed) && parsed.length > 0) return parsed.map(String).filter(Boolean)
  }
  return raw.split(/[\n,]+/).map(part => part.trim()).filter(Boolean)
}

function makeRealityShortIdUpdate(caps: InboundFormCapabilities, form: InboundForm, newId: string) {
  const order = caps.securityFieldOrderByType.reality ?? []
  const key = order.includes('shortIds') ? 'shortIds' : 'shortId'
  const fieldName = securityFieldName(key)
  const def = caps.securityFieldDefinitions.reality?.[key]
  const current = String(form.getValues(fieldName) ?? '')
  const parts = realityShortIdParts(current, def)
  if (!parts.includes(newId)) parts.push(newId)
  if (def && inferParityFieldMode(def) === 'stringList') {
    return { key, fieldName, text: outboundSettingToString(parts, def), patchValue: () => parts }
  }
  const text = parts.join('\n')
  const legacy = key === 'shortIds' || parts.length !== 1 ? parts : parts[0] ?? newId
  return { key, fieldName, text, patchValue: () => def ? parseOutboundSettingValue(def, text) : legacy }
}

function pemContentLines(text: string): string[] {
  return text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

function tlsCertificateFromForm(item: TlsCertificateUiItem) {
  const ocsp = item.ocspStapling.trim()
  const seconds = ocsp === '' ? undefined : Number(ocsp)
  const base = {
    ...(seconds !== undefined && Number.isFinite(seconds) ? { ocspStapling: seconds } : {}),
    serveOnNode: item.serveOnNode,
  }
  if (item.mode === 'content') {
    return { ...base, certificate: pemContentLines(item.certificate), key: pemContentLines(item.key) }
  }
  return { ...base, certificateFile: item.certificateFile.trim(), keyFile: item.keyFile.trim() }
}

function syncInboundTransportField(
  inbound: Inbound, type: string, key: string, context: TransportHydration, options: Parameters<InboundForm['setValue']>[2],
): void {
  const { mode, caps, form } = context
  const def = caps.transportSettingsFieldDefinitions[type]?.[key]
  if (!def) return
  const name = transportFieldName(key)
  if (mode === 'add' && isJsonRawMessageField(def)) {
    const current = form.getValues(name)
    if (typeof current !== 'string' || current.trim() === '') form.setValue(name, '', options)
    return
  }
  form.setValue(name, outboundSettingToString(readInboundTransportField(getInboundTransportRecord(inbound), type, key), def), options)
}

function buildGeneratedInboundTag(protocol: string, network?: string, security?: string, port?: string): string {
  // Fixed-transport protocols (hysteria, masque) do not repeat the transport name.
  const parts = [protocol]
  if (network && network !== protocol) parts.push(network)
  if (security && security !== 'none') parts.push(security)
  if (port) parts.push(port)
  return parts.join(' ').toUpperCase().replace(',', ' ')
}

function isMldsa65PairReadyForCheck(seed: string, verify: string): boolean {
  // Zod covers empty half-pairs and syntactically invalid key material.
  return !!seed && !!verify && validateMldsa65Seed(seed).ok && validateMldsa65Verify(verify).ok
}

function buildInboundTableColumns(t: TFunction): ColumnDef<Inbound, unknown>[] {
  const index: ColumnDef<Inbound, unknown> = { id: 'index', header: '#', cell: ({ row }) => row.index + 1 }
  const tag: ColumnDef<Inbound, unknown> = {
    accessorKey: 'tag',
    header: () => t('coreEditor.col.tag', { defaultValue: 'Tag' }),
    cell: ({ row }) => <span className="text-xs">{row.original.tag}</span>,
  }
  const protocol: ColumnDef<Inbound, unknown> = {
    accessorKey: 'protocol',
    header: () => t('coreEditor.col.protocol', { defaultValue: 'Protocol' }),
    cell: ({ row }) => formatInboundProtocolForUi(row.original.protocol, t),
  }
  const port: ColumnDef<Inbound, unknown> = {
    id: 'port',
    header: () => t('coreEditor.col.port', { defaultValue: 'Port' }),
    cell: ({ row }) => formatInboundPort(row.original),
  }
  return [index, tag, protocol, port]
}

async function prepareNewInboundDraft(profile: Profile): Promise<{ created: Inbound; encryptionGenerated: boolean }> {
  const created = createDefaultInbound({
    protocol: 'vless',
    transport: 'tcp',
    security: 'none',
    port: randomInboundPort(profile),
    clientDefaults: 'empty',
  })
  try {
    // Default options use native (lightweight) encryption.
    const { x25519 } = await generateVlessEncryption(createDefaultVlessOptions())
    return { created: { ...created, encryption: x25519.encryption, decryption: x25519.decryption }, encryptionGenerated: true }
  } catch {
    // Open even if key generation fails; the user can generate manually.
    return { created, encryptionGenerated: false }
  }
}

type NewInboundDraftTarget = {
  initialDraftRef: { current: Inbound | null }
  initialCapturedRef: { current: boolean }
  setDraftInbound: (inbound: Inbound) => void
  setDialogMode: (mode: DialogMode) => void
  setIsTagAutoGenerated: (auto: boolean) => void
  setIsPortAutoGenerated: (auto: boolean) => void
  setVlessDecryptionJustGenerated: (generated: boolean) => void
  setDetailOpen: (open: boolean) => void
}

async function openPreparedInboundDraft(profile: Profile, target: NewInboundDraftTarget, inFlight: { current: boolean }): Promise<void> {
  try {
    const { created, encryptionGenerated } = await prepareNewInboundDraft(profile)
    target.initialDraftRef.current = created
    target.setDraftInbound(created)
    target.setDialogMode('add')
    target.setIsTagAutoGenerated(true)
    target.setIsPortAutoGenerated(true)
    target.setVlessDecryptionJustGenerated(encryptionGenerated)
    target.setDetailOpen(true)
    target.initialCapturedRef.current = false
  } finally {
    inFlight.current = false
  }
}

const INBOUND_ADDRESS_FORM_DEFAULTS = {
  protocol: 'vless',
  tag: '',
  listen: '',
  port: '',
}

const INBOUND_PROTOCOL_FORM_DEFAULTS = {
  vlessEncryptionMethod: 'none',
  encryption: 'none',
  decryption: '',
  vlessFlow: '',
  shadowsocksMethod: CORE_EDITOR_SHADOWSOCKS_ENCRYPTION_METHODS[0].value,
  shadowsocksPassword: '',
  shadowsocksNetwork: 'tcp,udp',
}

const INBOUND_LOCAL_LINK_FORM_DEFAULTS = {
  tunnelRewriteAddress: '',
  tunnelRewritePort: '',
  tunnelAllowedNetwork: 'tcp,udp',
  tunnelFollowRedirect: 'true',
  tunName: '',
  tunMtu: '',
  wgSecretKey: '',
  wgMtu: '',
  wgReserved: '',
}

const INBOUND_ADVANCED_FORM_DEFAULTS = {
  transport: 'tcp',
  security: 'none',
  realityKeyMode: 'manual',
  hysteriaObfsEnabled: 'false',
  hysteriaObfsPassword: '',
  hysteriaObfsPacketSize: '',
}

function useInboundWorkspace() {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const profile = useCoreEditorStore(s => s.xrayProfile)
  const updateXrayProfile = useCoreEditorStore(s => s.updateXrayProfile)
  const coreId = useCoreEditorStore(s => s.coreId)
  const hasActualChanges = useCoreEditorStore(selectCoreEditorHasActualChanges)
  const { assertNoPersistBlockingErrors } = useXrayPersistModifyGuard()
  return {
    t, dir, profile, updateXrayProfile,
    coreId, hasActualChanges, assertNoPersistBlockingErrors,
  }
}

function useInboundDraftAnchors() {
  const initialDraftRef = useRef<Inbound | null>(null)
  const initialCapturedRef = useRef(false)
  const beginAddInboundInFlightRef = useRef(false)
  return { initialDraftRef, initialCapturedRef, beginAddInboundInFlightRef }
}

function useInboundNavigationState() {
  const [selected, setSelected] = useState(0)
  const [detailOpen, setDetailOpen] = useState(false)
  const [dialogMode, setDialogMode] = useState<DialogMode>('edit')
  const [draftInbound, setDraftInbound] = useState<Inbound | null>(null)
  const [editOriginalInbound, setEditOriginalInbound] = useState<Inbound | null>(null)
  /** Inputs of the MASQUE / XDrive boxes holding text that does not parse; kept outside the form so its resets never clear it. */
  const [invalidStreamInputs, setInvalidStreamInputs] = useState<readonly string[]>([])
  const [blockAddWhileDraftOpen, setBlockAddWhileDraftOpen] = useState(false)
  const [isTagAutoGenerated, setIsTagAutoGenerated] = useState(true)
  const [isPortAutoGenerated, setIsPortAutoGenerated] = useState(true)
  const anchors = useInboundDraftAnchors()
  return {
    ...anchors, selected, setSelected, detailOpen, setDetailOpen,
    dialogMode, setDialogMode, draftInbound, setDraftInbound,
    editOriginalInbound, setEditOriginalInbound, invalidStreamInputs, setInvalidStreamInputs,
    blockAddWhileDraftOpen, setBlockAddWhileDraftOpen, isTagAutoGenerated, setIsTagAutoGenerated,
    isPortAutoGenerated, setIsPortAutoGenerated,
  }
}

function useRealityCredentialUiState() {
  const [isGeneratingRealityKeyPair, setIsGeneratingRealityKeyPair] = useState(false)
  const [isGeneratingRealityShortId, setIsGeneratingRealityShortId] = useState(false)
  const [isGeneratingMldsa65, setIsGeneratingMldsa65] = useState(false)
  const [isRealityScanOpen, setIsRealityScanOpen] = useState(false)
  const [realityScanTarget, setRealityScanTarget] = useState('')
  const [echUsageOption, setEchUsageOption] = useState<'default' | 'required' | 'preferred'>('default')
  return {
    isGeneratingRealityKeyPair, setIsGeneratingRealityKeyPair, isGeneratingRealityShortId, setIsGeneratingRealityShortId,
    isGeneratingMldsa65, setIsGeneratingMldsa65, isRealityScanOpen, setIsRealityScanOpen,
    realityScanTarget, setRealityScanTarget, echUsageOption, setEchUsageOption,
  }
}

function useInboundCredentialUiState() {
  const reality = useRealityCredentialUiState()
  const [isGeneratingShadowsocksPassword, setIsGeneratingShadowsocksPassword] = useState(false)
  const [shadowsocksPasswordJustGenerated, setShadowsocksPasswordJustGenerated] = useState(false)
  const [vlessDecryptionJustGenerated, setVlessDecryptionJustGenerated] = useState(false)
  const [vlessAdvancedOpen, setVlessAdvancedOpen] = useState(false)
  const [vlessAdvancedSeed, setVlessAdvancedSeed] = useState<VlessBuilderOptions | undefined>(undefined)
  return {
    ...reality, isGeneratingShadowsocksPassword, setIsGeneratingShadowsocksPassword, shadowsocksPasswordJustGenerated, setShadowsocksPasswordJustGenerated,
    vlessDecryptionJustGenerated, setVlessDecryptionJustGenerated, vlessAdvancedOpen, setVlessAdvancedOpen,
    vlessAdvancedSeed, setVlessAdvancedSeed,
  }
}

type UseXhttpSessionTableModeInput =
  Pick<ReturnType<typeof useInboundNavigationState>, 'detailOpen'>

function useXhttpSessionTableMode(input: UseXhttpSessionTableModeInput) {
  const { detailOpen } = input
  const [sessionIdTableCustomMode, setSessionIdTableCustomMode] = useState(false)
  useEffect(() => {
    if (detailOpen) setSessionIdTableCustomMode(false)
  }, [detailOpen])
  return { sessionIdTableCustomMode, setSessionIdTableCustomMode }
}

function useTunnelPendingMappings() {
  const [tunnelBlankPortMapRows, setTunnelBlankPortMapRows] = useState<{ listenPort: string; target: string }[]>([])
  const tunnelBlankPortMapRowsRef = useRef(tunnelBlankPortMapRows)
  tunnelBlankPortMapRowsRef.current = tunnelBlankPortMapRows
  return { tunnelBlankPortMapRows, setTunnelBlankPortMapRows, tunnelBlankPortMapRowsRef }
}

type UseEffectiveInboundSelectionInput =
  Pick<ReturnType<typeof useInboundNavigationState>, 'draftInbound' | 'selected'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 'profile'>

function useEffectiveInboundSelection(input: UseEffectiveInboundSelectionInput) {
  const { draftInbound, profile, selected } = input
  const inbound = useMemo(() => {
    if (!profile) return undefined
    if (draftInbound) return draftInbound
    return profile.inbounds[selected]
  }, [profile, draftInbound, selected])
  return { inbound }
}

type UseInboundPatchActionsInput =
  Pick<ReturnType<typeof useInboundNavigationState>, 'draftInbound' | 'selected' | 'setDraftInbound'> &
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 'updateXrayProfile'>

function useInboundPatchActions(input: UseInboundPatchActionsInput) {
  const { draftInbound, inbound, selected, setDraftInbound, updateXrayProfile } = input
  const patchInboundRef = useRef<((patch: Partial<Inbound>) => void) | undefined>(undefined)
  const replaceEffectiveInbound = (next: Inbound) => {
    if (draftInbound !== null) setDraftInbound(next)
    else updateXrayProfile(p => replaceProfileInbound(p, selected, next))
  }
  const patchInbound = (patch: Partial<Inbound>) => {
    if (!inbound || inbound.protocol === 'unmanaged') return
    const merged = applyPartialInbound(inbound, patch)
    if (draftInbound !== null) setDraftInbound(merged)
    else updateXrayProfile(p => replaceProfileInbound(p, selected, merged))
  }
  patchInboundRef.current = patchInbound
  return { patchInboundRef, replaceEffectiveInbound, patchInbound }
}

type UseInboundProtocolChoicesInput =
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'>

function useInboundProtocolChoices(input: UseInboundProtocolChoicesInput) {
  const { inbound } = input
  const visibility = useMemo(() => (inbound ? getInboundFieldVisibility(inbound) : null), [inbound])
  const caps = useMemo(() => getInboundFormCapabilities(), [])
  const protocolSelectOptions = useMemo(() => {
    const visibleProtocols = caps.protocolOrder.filter(p => caps.protocols[p] && p !== 'dokodemo-door')
    // Keep legacy value selectable when editing an existing legacy inbound.
    if (inbound?.protocol === 'dokodemo-door' && !visibleProtocols.includes('dokodemo-door')) {
      visibleProtocols.push('dokodemo-door')
    }
    return sortInboundProtocolsForUi(visibleProtocols)
  }, [caps, inbound?.protocol])
  const tunnelCommittedPortMapRows = useMemo(() => {
    if (!inbound || !isTunnelInboundProtocol(inbound.protocol)) return []
    return readTunnelPortMapRowsFromInbound(inbound)
  }, [inbound])
  return { visibility, caps, protocolSelectOptions, tunnelCommittedPortMapRows }
}

type UseInboundStreamChoicesInput =
  Pick<ReturnType<typeof useInboundProtocolChoices>, 'caps'> &
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'>

function useInboundStreamChoices(input: UseInboundStreamChoicesInput) {
  const { caps, inbound } = input
  const transportSelectOptions = useMemo(() => {
    if (!inbound || inbound.protocol === 'unmanaged') return []
    if (!('transport' in inbound) || !inbound.transport) return []
    const securityType = 'security' in inbound ? inbound.security?.type : undefined
    return getInboundTransportSelectOptions(caps, {
      protocol: inbound.protocol,
      securityType,
      currentTransportType: inbound.transport.type,
    })
  }, [caps, inbound])
  const securitySelectOptions = useMemo(() => {
    if (!inbound || inbound.protocol === 'unmanaged') return []
    return getInboundSecuritySelectOptions(caps, inbound.protocol, 'security' in inbound ? inbound.security?.type : undefined)
  }, [caps, inbound])
  return { transportSelectOptions, securitySelectOptions }
}

type UseSelectedRealityPresetInput =
  Pick<ReturnType<typeof useInboundWorkspace>, 'profile'> &
  Pick<ReturnType<typeof useInboundNavigationState>, 'selected'>

function useSelectedRealityPreset(input: UseSelectedRealityPresetInput) {
  const { profile, selected } = input
  const realityPresetId = useMemo(() => {
    if (!profile || !profile.inbounds[selected]) return undefined
    const inbounds = profileToPersistedConfig(profile).inbounds
    const row = Array.isArray(inbounds) ? inbounds[selected] as Record<string, unknown> | undefined : undefined
    const stream = row?.streamSettings as Record<string, unknown> | undefined
    const reality = stream?.realitySettings as Record<string, unknown> | undefined
    return typeof reality?.waylanePresetId === 'string' ? reality.waylanePresetId : undefined
  }, [profile, selected])
  return { realityPresetId }
}

type UseInboundFormInstanceInput =
  Pick<ReturnType<typeof useInboundProtocolChoices>, 'caps'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

function useInboundFormInstance(input: UseInboundFormInstanceInput) {
  const { caps, t } = input
  const inboundDialogSchema = useMemo(() => createInboundDialogSchema(caps, t), [caps, t])
  const form = useForm<InboundDialogFormValues>({
    resolver: zodResolver(inboundDialogSchema) as unknown as Resolver<InboundDialogFormValues>,
    defaultValues: {
      ...INBOUND_ADDRESS_FORM_DEFAULTS,
      ...INBOUND_PROTOCOL_FORM_DEFAULTS,
      ...INBOUND_LOCAL_LINK_FORM_DEFAULTS,
      ...INBOUND_ADVANCED_FORM_DEFAULTS,
    },
    // `onSubmit`: REALITY rules use `superRefine` on the whole form — with `onTouched`, focusing
    // e.g. Security runs the resolver once and surfaces every REALITY field error at once. With
    // `onSubmit`, errors appear when saving; then `reValidateMode: 'onChange'` clears them as values are fixed.
    mode: 'onSubmit',
    reValidateMode: 'onChange',
  })
  const syncOpts = { shouldValidate: false, shouldDirty: false } as const
  return { inboundDialogSchema, form, syncOpts }
}

type UseRealityFormRevalidationInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'>

function useRealityFormRevalidation(input: UseRealityFormRevalidationInput) {
  const { form } = input
  /** `reValidateMode: 'onChange'` only runs after `isSubmitted`; we use `trigger()` on save, not `handleSubmit`, so re-run REALITY checks when those fields change. */
  const revalidateRealityInboundForm = useCallback(() => {
    if (form.getValues('security') !== 'reality') return
    void form.trigger(realityInboundZodTriggerFieldNames())
  }, [form])
  return { revalidateRealityInboundForm }
}

type UseTunnelFormReseedingInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form' | 'syncOpts'>

function useTunnelFormReseeding(input: UseTunnelFormReseedingInput) {
  const { form, syncOpts } = input
  const syncTunnelFormFieldsFromInbound = useCallback(
    (nextIb: Inbound) => {
      if (!isTunnelInboundProtocol(nextIb.protocol)) {
        form.setValue('tunnelRewriteAddress', '', syncOpts)
        form.setValue('tunnelRewritePort', '', syncOpts)
        form.setValue('tunnelAllowedNetwork', 'tcp,udp', syncOpts)
        form.setValue('tunnelFollowRedirect', 'true', syncOpts)
        return
      }
      form.setValue('tunnelRewriteAddress', tunnelAddressForForm(nextIb), syncOpts)
      form.setValue('tunnelRewritePort', tunnelTargetPortForForm(nextIb), syncOpts)
      form.setValue('tunnelAllowedNetwork', tunnelNetworkSelectValue(nextIb), syncOpts)
      form.setValue('tunnelFollowRedirect', tunnelFollowRedirectForForm(nextIb), syncOpts)
    },
    [form],
  )
  return { syncTunnelFormFieldsFromInbound }
}

type UseTunFormReseedingInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form' | 'syncOpts'>

function useTunFormReseeding(input: UseTunFormReseedingInput) {
  const { form, syncOpts } = input
  const syncTunFormFieldsFromInbound = useCallback(
    (nextIb: Inbound) => {
      if (nextIb.protocol !== 'tun') {
        form.setValue('tunName', '', syncOpts)
        form.setValue('tunMtu', '', syncOpts)
        return
      }
      form.setValue('tunName', typeof (nextIb as { name?: unknown }).name === 'string' ? String((nextIb as { name?: unknown }).name) : '', syncOpts)
      form.setValue('tunMtu', typeof (nextIb as { mtu?: unknown }).mtu === 'number' ? String((nextIb as { mtu?: number }).mtu) : '', syncOpts)
    },
    [form],
  )
  return { syncTunFormFieldsFromInbound }
}

type UseWireguardFormReseedingInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form' | 'syncOpts'>

function useWireguardFormReseeding(input: UseWireguardFormReseedingInput) {
  const { form, syncOpts } = input
  const syncWireguardFormFieldsFromInbound = useCallback(
    (nextIb: Inbound) => {
      if (nextIb.protocol !== 'wireguard') {
        form.setValue('wgSecretKey', '', syncOpts)
        form.setValue('wgMtu', '', syncOpts)
        form.setValue('wgReserved', '', syncOpts)
        return
      }
      form.setValue('wgSecretKey', typeof (nextIb as { secretKey?: unknown }).secretKey === 'string' ? String((nextIb as { secretKey?: unknown }).secretKey) : '', syncOpts)
      const wgTexts = wireguardInboundFormTexts(nextIb, { mtu: form.getValues('wgMtu') ?? '', reserved: form.getValues('wgReserved') ?? '' })
      form.setValue('wgMtu', wgTexts.mtu, syncOpts)
      form.setValue('wgReserved', wgTexts.reserved, syncOpts)
    },
    [form],
  )
  return { syncWireguardFormFieldsFromInbound }
}

type UseSelectedProfileReferencesInput =
  Pick<ReturnType<typeof useInboundWorkspace>, 'profile'>

function useSelectedProfileReferences(input: UseSelectedProfileReferencesInput) {
  const { profile } = input
  const profileRef = useRef(profile)
  profileRef.current = profile
  /** `dialogMode:selected` of the open dialog, so the reset below can tell a patch of the same row from a newly opened one. */
  const formRowKeyRef = useRef<string | null>(null)
  return { profileRef, formRowKeyRef }
}

type UseHydrateInboundFormInput =
  Pick<ReturnType<typeof useInboundProtocolChoices>, 'caps'> &
  Pick<ReturnType<typeof useInboundNavigationState>, 'detailOpen' | 'dialogMode' | 'draftInbound' | 'selected'> &
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useSelectedProfileReferences>, 'formRowKeyRef' | 'profileRef'> &
  Pick<ReturnType<typeof useSelectedRealityPreset>, 'realityPresetId'>

function hydrateFocusedInboundForm(input: UseHydrateInboundFormInput): void {
  const { caps, detailOpen, dialogMode, draftInbound, form, formRowKeyRef, profileRef, realityPresetId, selected } = input
  if (!detailOpen) {
    formRowKeyRef.current = null
    return
  }
  const profile = profileRef.current
  const row = draftInbound ?? profile?.inbounds[selected]
  if (!profile || !row || row.protocol === 'unmanaged') return
  const rowKey = `${dialogMode}:${selected}`
  const sameRow = formRowKeyRef.current === rowKey
  formRowKeyRef.current = rowKey
  const wgErrors = sameRow ? WIREGUARD_INBOUND_FORM_FIELDS.filter(name => form.getFieldState(name).error) : []
  const context = { mode: dialogMode, readDraftValue: (key: string) => form.getValues(key), caps }
  const next = buildInboundFormSnapshot(row, context, sameRow, realityPresetId ? 'preset' : 'manual')
  form.reset(next, { keepErrors: false, keepTouched: false, keepDirty: false })
  if (wgErrors.length > 0) void form.trigger(wgErrors)
}

function useHydrateInboundForm(input: UseHydrateInboundFormInput) {
  const { caps, detailOpen, selected, dialogMode, draftInbound } = input
  // Reset only when the active row changes, not when the form object rerenders.
  useEffect(() => hydrateFocusedInboundForm(input), [caps, detailOpen, selected, dialogMode, draftInbound])
}

type UseClearUnselectedTunnelRowsInput =
  Pick<ReturnType<typeof useInboundNavigationState>, 'detailOpen' | 'dialogMode' | 'draftInbound' | 'selected'> &
  Pick<ReturnType<typeof useSelectedProfileReferences>, 'profileRef'> &
  Pick<ReturnType<typeof useTunnelPendingMappings>, 'setTunnelBlankPortMapRows'>

function useClearUnselectedTunnelRows(input: UseClearUnselectedTunnelRowsInput) {
  const {
    detailOpen, dialogMode, draftInbound, profileRef, selected,
    setTunnelBlankPortMapRows,
  } = input
  useEffect(() => {
    if (!detailOpen) return
    const p = profileRef.current
    if (!p) return
    const row = draftInbound ?? p.inbounds[selected]
    if (row && isTunnelInboundProtocol(row.protocol)) setTunnelBlankPortMapRows([])
  }, [detailOpen, selected, dialogMode, draftInbound])
}

type UseGeneratedInboundTagInput =
  Pick<ReturnType<typeof useInboundNavigationState>, 'dialogMode' | 'isTagAutoGenerated'> &
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'patchInbound'>

function useGeneratedInboundTag(input: UseGeneratedInboundTagInput) {
  const { dialogMode, form, isTagAutoGenerated, patchInbound } = input
  const watchedProtocol = form.watch('protocol')
  const watchedPort = form.watch('port')
  const watchedTransport = form.watch('transport')
  const watchedSecurity = form.watch('security')
  const watchedRealityKeyMode: 'preset' | 'manual' = form.watch('realityKeyMode') === 'preset' ? 'preset' : 'manual'
  const watchedShadowsocksNetwork = form.watch('shadowsocksNetwork')
  useEffect(() => {
    if (dialogMode !== 'add' || !isTagAutoGenerated || !watchedProtocol) return
    const network = watchedProtocol === 'shadowsocks' ? watchedShadowsocksNetwork : watchedTransport
    const tag = buildGeneratedInboundTag(watchedProtocol, network, watchedSecurity, watchedPort)
    form.setValue('tag', tag)
    patchInbound({ tag })
  }, [dialogMode, isTagAutoGenerated, watchedProtocol, watchedPort, watchedTransport, watchedSecurity, watchedShadowsocksNetwork])
  return {
    watchedProtocol, watchedPort, watchedTransport, watchedSecurity,
    watchedRealityKeyMode, watchedShadowsocksNetwork,
  }
}

type UseInboundTableInput =
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

function useInboundTable(input: UseInboundTableInput) {
  const { t } = input
  const columns = useMemo(() => buildInboundTableColumns(t), [t])
  return { columns }
}

type UseInboundDraftCreationInput =
  Pick<ReturnType<typeof useInboundNavigationState>, 'beginAddInboundInFlightRef' | 'detailOpen' | 'dialogMode' | 'draftInbound' | 'initialCapturedRef' | 'initialDraftRef' | 'setBlockAddWhileDraftOpen' | 'setDetailOpen' | 'setDialogMode' | 'setDraftInbound' | 'setIsPortAutoGenerated' | 'setIsTagAutoGenerated'> &
  Pick<XrayInboundsSectionProps, 'headerAddEpoch' | 'headerAddPulse'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 'profile'> &
  Pick<ReturnType<typeof useInboundCredentialUiState>, 'setVlessDecryptionJustGenerated'>

function startInboundDraft(input: UseInboundDraftCreationInput): void {
  const { detailOpen, dialogMode, draftInbound, profile, setBlockAddWhileDraftOpen, beginAddInboundInFlightRef } = input
  if (!profile) return
  if (detailOpen && dialogMode === 'add' && draftInbound !== null) {
    setBlockAddWhileDraftOpen(true)
    return
  }
  if (beginAddInboundInFlightRef.current) return
  beginAddInboundInFlightRef.current = true
  void openPreparedInboundDraft(profile, input, beginAddInboundInFlightRef)
}

function useInboundDraftCreation(input: UseInboundDraftCreationInput) {
  const { profile, detailOpen, dialogMode, draftInbound, headerAddPulse, headerAddEpoch } = input
  const beginAddInbound = useCallback(() => startInboundDraft(input), [profile, detailOpen, dialogMode, draftInbound])
  useSectionHeaderAddPulseEffect(headerAddPulse, headerAddEpoch, 'inbounds', beginAddInbound)
  return { beginAddInbound }
}

type UseInboundStreamFormReseedingInput =
  Pick<ReturnType<typeof useInboundProtocolChoices>, 'caps'> &
  Pick<ReturnType<typeof useInboundNavigationState>, 'dialogMode'> &
  Pick<ReturnType<typeof useInboundFormInstance>, 'form' | 'syncOpts'>

function reseedInboundSecurity(input: UseInboundStreamFormReseedingInput, row: Inbound): void {
  const { caps, form, syncOpts } = input
  const security = getInboundSecurityRecord(row)
  const type = security?.type
  if (typeof type !== 'string') return
  for (const key of getInboundSecurityFieldOrder(caps, type)) {
    const definition = getInboundSecurityFieldDefinition(caps, type, key)
    if (definition) form.setValue(securityFieldName(key), outboundSettingToString(security?.[key], definition), syncOpts)
  }
}

function reseedInboundTransport(input: UseInboundStreamFormReseedingInput, row: Inbound): void {
  const { form, caps, dialogMode, syncOpts } = input
  const type = getInboundTransportRecord(row)?.type
  if (typeof type !== 'string') return
  const context = { mode: dialogMode, form, caps }
  for (const key of caps.transportSettingsFieldOrderByType[type] ?? []) {
    syncInboundTransportField(row, type, key, context, syncOpts)
  }
}

function useInboundStreamFormReseeding(input: UseInboundStreamFormReseedingInput) {
  return {
    syncSecurityFormFields: (row: Inbound) => reseedInboundSecurity(input, row),
    syncTransportFormFields: (row: Inbound) => reseedInboundTransport(input, row),
  }
}

type UseStoredInboundSecurityInput =
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'>

function useStoredInboundSecurity(input: UseStoredInboundSecurityInput) {
  const { inbound } = input
  const inboundSecurity = useMemo(() => (inbound ? getInboundSecurityRecord(inbound) : null), [inbound])
  const inboundSecurityType = useMemo(() => (typeof inboundSecurity?.type === 'string' ? inboundSecurity.type : undefined), [inboundSecurity])
  return { inboundSecurity, inboundSecurityType }
}

type UseVlessFlowProjectionInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'>

function checkVlessFlowSupport(
  securityType: ReturnType<typeof effectiveSecurityTypeForVlessInboundFlow>,
  transportType: ReturnType<typeof effectiveTransportTypeForVlessInboundFlow>,
  encryption: string,
): boolean {
  return vlessInboundFlowAllowed({ securityType, transportType, encryption })
}

function useVlessFlowProjection(input: UseVlessFlowProjectionInput) {
  const { form, inbound } = input
  const vlessStoredFlow = useMemo(() => (inbound && inbound.protocol === 'vless' ? vlessInboundFlowForForm(inbound) : ''), [inbound])
  const watchedInboundSecurity = form.watch('security')
  const watchedVlessEncryption = form.watch('encryption')
  const securityForVlessInboundFlow = useMemo(() => effectiveSecurityTypeForVlessInboundFlow(inbound, watchedInboundSecurity), [inbound, watchedInboundSecurity])
  const transportForVlessInboundFlow = useMemo(() => effectiveTransportTypeForVlessInboundFlow(inbound), [inbound])
  const vlessInboundFlowsOk = useMemo(
    () => checkVlessFlowSupport(securityForVlessInboundFlow, transportForVlessInboundFlow, watchedVlessEncryption),
    [securityForVlessInboundFlow, transportForVlessInboundFlow, watchedVlessEncryption],
  )
  return {
    vlessStoredFlow, watchedInboundSecurity, watchedVlessEncryption, securityForVlessInboundFlow,
    transportForVlessInboundFlow, vlessInboundFlowsOk,
  }
}

type UseInboundTlsCatalogInput =
  Pick<ReturnType<typeof useInboundNavigationState>, 'detailOpen'> &
  Pick<ReturnType<typeof useStoredInboundSecurity>, 'inboundSecurity' | 'inboundSecurityType'>

function useInboundTlsCatalog(input: UseInboundTlsCatalogInput) {
  const { detailOpen, inboundSecurity, inboundSecurityType } = input
  const tlsCertificates = useMemo(
    () => (inboundSecurityType === 'tls' ? tlsCertificatesForUi((inboundSecurity as Record<string, unknown> | null)?.certificates) : []),
    [inboundSecurityType, inboundSecurity],
  )
  // Read only catalog metadata here. Xray TLS catalog bindings belong to an assigned Node,
  // not to a saved Xray Core; do not turn a selected resource into inline PEM JSON.
  const tlsCatalog = useCoreTlsResourceCatalog(detailOpen && inboundSecurityType === 'tls')
  return { tlsCertificates, tlsCatalog }
}

type UseSecurityFieldConfigurationInput =
  Pick<ReturnType<typeof useInboundProtocolChoices>, 'caps'> &
  Pick<ReturnType<typeof useStoredInboundSecurity>, 'inboundSecurityType'>

function inboundSecurityFieldOrder({ caps, inboundSecurityType }: UseSecurityFieldConfigurationInput): string[] {
  if (!inboundSecurityType) return []
  const order = getInboundSecurityFieldOrder(caps, inboundSecurityType)
  const definitions: Record<string, XrayGeneratedFormField | undefined> = {
    ...(caps.securityFieldDefinitions[inboundSecurityType] ?? {}),
    ...(inboundSecurityType === 'reality' ? { xver: REALITY_XVER_FIELD } : {}),
  }
  const isBoolean = (key: string) => {
    const definition = definitions[key]
    return definition ? isBooleanParityField(definition) : false
  }
  return [...order].sort((left, right) => Number(isBoolean(left)) - Number(isBoolean(right)))
}

function useSecurityFieldConfiguration(input: UseSecurityFieldConfigurationInput) {
  const { caps, inboundSecurityType } = input
  const securityFieldOrder = useMemo(() => inboundSecurityFieldOrder(input), [caps, inboundSecurityType])
  return { securityFieldOrder }
}

type UseSecurityPanelLayoutInput =
  Pick<ReturnType<typeof useStoredInboundSecurity>, 'inboundSecurityType'> &
  Pick<ReturnType<typeof useSecurityFieldConfiguration>, 'securityFieldOrder'>

function useSecurityPanelLayout(input: UseSecurityPanelLayoutInput) {
  const { inboundSecurityType, securityFieldOrder } = input
  const displaySecurityFieldOrder = useMemo(
    () => (inboundSecurityType === 'reality' ? reorderRealitySecurityFieldOrder(securityFieldOrder) : securityFieldOrder),
    [inboundSecurityType, securityFieldOrder],
  )
  const displaySecurityFieldOrderMain = useMemo(
    () => (inboundSecurityType === 'tls' ? displaySecurityFieldOrder.filter(k => !INBOUND_TLS_BOOLEAN_GRID_KEYS.has(k)) : displaySecurityFieldOrder),
    [inboundSecurityType, displaySecurityFieldOrder],
  )
  const inboundTlsBooleanGridFieldOrder = useMemo(
    () => (inboundSecurityType === 'tls' ? displaySecurityFieldOrder.filter(k => INBOUND_TLS_BOOLEAN_GRID_KEYS.has(k)) : []),
    [inboundSecurityType, displaySecurityFieldOrder],
  )
  return { displaySecurityFieldOrder, displaySecurityFieldOrderMain, inboundTlsBooleanGridFieldOrder }
}

type UseStoredInboundTransportInput =
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'>

function useStoredInboundTransport(input: UseStoredInboundTransportInput) {
  const { inbound } = input
  const inboundTransport = useMemo(() => (inbound ? getInboundTransportRecord(inbound) : null), [inbound])
  const inboundTransportType = useMemo(() => (typeof inboundTransport?.type === 'string' ? inboundTransport.type : undefined), [inboundTransport])
  return { inboundTransport, inboundTransportType }
}

type UseInboundStreamDiagnosticsInput =
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

function useInboundStreamDiagnostics(input: UseInboundStreamDiagnosticsInput) {
  const { inbound, t } = input
  /** Kit issues the MASQUE and XDrive forms own (`[]` for other inbounds), plus the panel's check of an inherited XDrive flow. */
  const inboundStreamFormIssues = useCallback(
    (ib: Inbound): StreamFieldIssue[] =>
      withXdriveInboundFlowIssue(
        streamFieldIssuesForInbound(ib),
        ib,
        t('coreEditor.xdrive.flowNotSupported', { defaultValue: 'XDrive does not support VLESS flow, and the users of this inbound inherit it. Set Flow to Default.' }),
      ),
    [t],
  )
  const streamFieldIssues = useMemo(() => (inbound ? inboundStreamFormIssues(inbound) : []), [inbound, inboundStreamFormIssues])
  return { inboundStreamFormIssues, streamFieldIssues }
}

type UseXhttpPaddingStateInput =
  Pick<ReturnType<typeof useStoredInboundTransport>, 'inboundTransport' | 'inboundTransportType'>

function useXhttpPaddingState(input: UseXhttpPaddingStateInput) {
  const { inboundTransport, inboundTransportType } = input
  const xhttpExtra = useMemo(() => getXhttpExtraRecord(inboundTransport), [inboundTransport])
  const xPaddingBytesKey = useMemo(() => resolveTransportMetaKey(xhttpExtra, 'xpaddingbytes', 'xPaddingBytes'), [xhttpExtra])
  const xPaddingObfsEnabled = useMemo(() => {
    if (inboundTransportType !== 'xhttp') return false
    const raw = getTransportMetaValue(xhttpExtra, 'xpaddingobfsmode')
    return raw === true || raw === 'true' || raw === 1 || raw === '1'
  }, [inboundTransportType, xhttpExtra])
  return { xhttpExtra, xPaddingBytesKey, xPaddingObfsEnabled }
}

type UseTransportFieldConfigurationInput =
  Pick<ReturnType<typeof useInboundProtocolChoices>, 'caps'> &
  Pick<ReturnType<typeof useStoredInboundTransport>, 'inboundTransportType'>

function useTransportFieldConfiguration(input: UseTransportFieldConfigurationInput) {
  const { caps, inboundTransportType } = input
  const transportSettingsFieldOrder = useMemo(() => {
    if (!inboundTransportType) return []
    const order = caps.transportSettingsFieldOrderByType[inboundTransportType] ?? []
    const defs = caps.transportSettingsFieldDefinitions[inboundTransportType]
    if (!defs) return order
    return [...order].sort((a, b) => {
      const defA = defs[a]
      const defB = defs[b]
      const isBoolA = defA ? isBooleanParityField(defA) : false
      const isBoolB = defB ? isBooleanParityField(defB) : false
      if (isBoolA && !isBoolB) return 1
      if (!isBoolA && isBoolB) return -1
      return 0
    })
  }, [inboundTransportType, caps])
  return { transportSettingsFieldOrder }
}

type UseTransportPanelLayoutInput =
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useStoredInboundTransport>, 'inboundTransportType'> &
  Pick<ReturnType<typeof useInboundStreamChoices>, 'transportSelectOptions'> &
  Pick<ReturnType<typeof useTransportFieldConfiguration>, 'transportSettingsFieldOrder'> &
  Pick<ReturnType<typeof useInboundProtocolChoices>, 'visibility'>

function useTransportPanelLayout(input: UseTransportPanelLayoutInput) {
  const { inbound, inboundTransportType, transportSelectOptions, transportSettingsFieldOrder, visibility } = input
  const showTransportTypeSelect = useMemo(() => inbound && inbound.protocol !== 'hysteria' && transportSelectOptions.length > 0, [inbound, transportSelectOptions])
  const showTransportSettings = useMemo(
    () => Boolean(inbound?.protocol !== 'hysteria' && visibility?.stream && inboundTransportType && transportSettingsFieldOrder.length > 0 && !inboundTransportHasDedicatedForm(inboundTransportType)),
    [inbound, visibility, inboundTransportType, transportSettingsFieldOrder],
  )
  const showTransportSection = useMemo(
    () => Boolean(showTransportTypeSelect || showTransportSettings || inboundTransportHasDedicatedForm(inboundTransportType)),
    [showTransportTypeSelect, showTransportSettings, inboundTransportType],
  )
  return { showTransportTypeSelect, showTransportSettings, showTransportSection }
}

type UseInboundFallbackPanelInput =
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useStoredInboundTransport>, 'inboundTransportType'>

function useInboundFallbackPanel(input: UseInboundFallbackPanelInput) {
  const { inbound, inboundTransportType } = input
  const showFallbacksEditor = useMemo(() => {
    if (!inbound) return false
    if (inbound.protocol !== 'vless' && inbound.protocol !== 'trojan') return false
    if (inboundTransportType !== 'tcp') return false
    return true
  }, [inbound, inboundTransportType])
  const inboundFallbacks = useMemo((): Fallback[] | undefined => {
    if (!inbound) return undefined
    if (inbound.protocol === 'vless' || inbound.protocol === 'trojan') return inbound.fallbacks
    return undefined
  }, [inbound])
  return { showFallbacksEditor, inboundFallbacks }
}

type UseTransportPatchActionInput =
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'patchInbound'>

function useTransportPatchAction(input: UseTransportPatchActionInput) {
  const { inbound, patchInbound } = input
  const patchTransport = useCallback(
    (patch: Record<string, unknown>) => {
      if (!inbound || !('transport' in inbound) || !inbound.transport) return
      const transport = applyInboundTransportPatch(inbound.transport, patch)
      patchInbound({ transport } as Partial<Inbound>)
    },
    [inbound],
  )
  return { patchTransport }
}

type UseXhttpMetadataWritesInput =
  Pick<ReturnType<typeof useStoredInboundTransport>, 'inboundTransport' | 'inboundTransportType'> &
  Pick<ReturnType<typeof useTransportPatchAction>, 'patchTransport'> &
  Pick<ReturnType<typeof useXhttpPaddingState>, 'xhttpExtra'>

function useXhttpMetadataWrites(input: UseXhttpMetadataWritesInput) {
  const { inboundTransport, inboundTransportType, patchTransport, xhttpExtra } = input
  const updateXhttpMetaBatch = useCallback(
    (updates: Record<string, unknown>) => {
      if (inboundTransportType !== 'xhttp') return
      patchTransport(buildXhttpMetadataPatch(inboundTransport, xhttpExtra, updates))
    },
    [inboundTransportType, xhttpExtra, inboundTransport, patchTransport],
  )
  const updateXhttpMeta = useCallback(
    (key: string, value: unknown) => updateXhttpMetaBatch({ [key]: value }),
    [updateXhttpMetaBatch],
  )
  return { updateXhttpMeta, updateXhttpMetaBatch }
}

type UseMaintainXhttpMetadataInput =
  Pick<ReturnType<typeof useStoredInboundTransport>, 'inboundTransport' | 'inboundTransportType'> &
  Pick<ReturnType<typeof useTransportPatchAction>, 'patchTransport'> &
  Pick<ReturnType<typeof useXhttpMetadataWrites>, 'updateXhttpMeta'> &
  Pick<ReturnType<typeof useXhttpPaddingState>, 'xPaddingBytesKey' | 'xPaddingObfsEnabled' | 'xhttpExtra'>

function useMaintainXhttpMetadata(input: UseMaintainXhttpMetadataInput) {
  const {
    inboundTransport, inboundTransportType, patchTransport, updateXhttpMeta, xPaddingBytesKey,
    xPaddingObfsEnabled, xhttpExtra,
  } = input
  useEffect(() => {
    if (inboundTransportType !== 'xhttp' || !xPaddingObfsEnabled) return
    const defaultBytes = xhttpDefaultPaddingBytes(xhttpExtra)
    if (defaultBytes !== undefined) updateXhttpMeta('xpaddingbytes', defaultBytes)
  }, [inboundTransportType, xPaddingObfsEnabled, xhttpExtra, xPaddingBytesKey, updateXhttpMeta])
  useEffect(() => {
    if (inboundTransportType !== 'xhttp' || !inboundTransport) return
    const patch = migrateInboundXhttpRootMetadata(inboundTransport, xhttpExtra)
    if (patch) patchTransport(patch)
  }, [inboundTransportType, inboundTransport, xhttpExtra, patchTransport])
}

type CreateInboundCloseActionsInput =
  Pick<ReturnType<typeof useInboundNavigationState>, 'initialCapturedRef' | 'setDetailOpen' | 'setDialogMode' | 'setDraftInbound' | 'setEditOriginalInbound' | 'setInvalidStreamInputs'>

function finishInboundDialog(input: CreateInboundCloseActionsInput): void {
  input.setDetailOpen(false)
  input.setDialogMode('edit')
  input.setDraftInbound(null)
  input.setEditOriginalInbound(null)
  input.setInvalidStreamInputs([])
  input.initialCapturedRef.current = false
}

function createInboundCloseActions(input: CreateInboundCloseActionsInput) {
  const finalizeDetailClose = () => finishInboundDialog(input)
  const handleDetailOpenChange = (open: boolean) => {
    if (open) input.setDetailOpen(true)
    else finalizeDetailClose()
  }
  return { finalizeDetailClose, handleDetailOpenChange }
}

type UseInboundTagValidationInput =
  Pick<ReturnType<typeof useInboundNavigationState>, 'dialogMode' | 'selected'> &
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 'profile' | 't'>

function useInboundTagValidation(input: UseInboundTagValidationInput) {
  const { dialogMode, form, profile, selected, t } = input
  const isTagDuplicate = useCallback(
    (candidateRaw: string): boolean => {
      if (!profile) return false
      return profileTagHasDuplicateUsage(profile, candidateRaw, dialogMode === 'edit' ? { owner: 'inbound', index: selected } : undefined)
    },
    [profile, dialogMode, selected],
  )
  const setDuplicateTagError = useCallback(
    (tagValue: string) => {
      form.setError('tag', {
        type: 'validate',
        message: profileDuplicateTagMessage(t, tagValue),
      })
    },
    [form, t],
  )
  return { isTagDuplicate, setDuplicateTagError }
}

type UseWireguardCommitValidationInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

function setRequiredWireguardSecret({ form, t }: UseWireguardCommitValidationInput): void {
  form.setError('wgSecretKey', {
    type: 'validate',
    message: t('validation.required', {
      field: t('coreEditor.inbound.wireguard.secretKey', { defaultValue: 'Secret Key' }),
      defaultValue: 'Secret Key is required',
    }),
  })
}

function wireguardInboundIsCommittable(input: UseWireguardCommitValidationInput, row: Inbound): boolean {
  if (!isWireguardInboundProtocol(row.protocol)) return true
  const { t } = input
  const secretKey = String((row as { secretKey?: unknown }).secretKey ?? '').trim()
  if (!secretKey) {
    setRequiredWireguardSecret(input)
    return false
  }
  const { invalid } = classifyWireguardAddresses(wireguardInboundAddresses((row as { address?: unknown }).address))
  if (invalid.length === 0) return true
  toast.error(t('coreEditor.inbound.wireguard.addressInvalid', { values: invalid.join(', '), defaultValue: 'Not an IP address or CIDR: {{values}}' }))
  return false
}

function useWireguardCommitValidation(input: UseWireguardCommitValidationInput) {
  const { form, t } = input
  const validateWireguardInboundForCommit = useCallback((row: Inbound) => wireguardInboundIsCommittable(input, row), [form, t])
  return { validateWireguardInboundForCommit }
}

type UseInboundStreamCommitGuardInput =
  Pick<ReturnType<typeof useInboundStreamDiagnostics>, 'inboundStreamFormIssues'> &
  Pick<ReturnType<typeof useInboundNavigationState>, 'invalidStreamInputs'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

function useInboundStreamCommitGuard(input: UseInboundStreamCommitGuardInput) {
  const { inboundStreamFormIssues, invalidStreamInputs, t } = input
  /** Blocks Add/Modify while a MASQUE / XDrive input holds text that does not parse, or the kit reports an error those forms own. */
  const assertStreamFormsCommittable = useCallback(
    (next: Inbound): boolean => guardStreamFormsCommit(t, invalidStreamInputs.length > 0, () => inboundStreamFormIssues(next)),
    [invalidStreamInputs, inboundStreamFormIssues, t],
  )
  return { assertStreamFormsCommittable }
}

type CreateMldsaCommitGuardInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

async function verifyInboundMldsaPair({ form, t }: CreateMldsaCommitGuardInput): Promise<boolean> {
  if (form.getValues('security') !== 'reality' || form.getValues('realityKeyMode') === 'preset') return true
  const seed = String(form.getValues(INBOUND_FORM_FIELD_SEC_MLDSA65_SEED) ?? '').trim()
  const verify = String(form.getValues(INBOUND_FORM_FIELD_SEC_MLDSA65_VERIFY) ?? '').trim()
  if (!isMldsa65PairReadyForCheck(seed, verify)) return true
  if (await mldsa65PairMatches(seed, verify)) {
    form.clearErrors(INBOUND_FORM_FIELD_SEC_MLDSA65_VERIFY)
    return true
  }
  form.setError(INBOUND_FORM_FIELD_SEC_MLDSA65_VERIFY, {
    type: 'manual',
    message: t('coreEditor.inbound.validation.mldsa65PairMismatch', {
      defaultValue: 'ML-DSA-65 verify does not match the seed. Generate a new pair or paste matching values.',
    }),
  })
  return false
}

function createMldsaCommitGuard(input: CreateMldsaCommitGuardInput) {
  return { assertMldsa65PairForCommit: () => verifyInboundMldsaPair(input) }
}

type CreateInboundAddChecksInput =
  Pick<ReturnType<typeof createMldsaCommitGuard>, 'assertMldsa65PairForCommit'> &
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useInboundTagValidation>, 'isTagDuplicate' | 'setDuplicateTagError'> &
  Pick<ReturnType<typeof useWireguardCommitValidation>, 'validateWireguardInboundForCommit'>

function createInboundAddChecks(input: CreateInboundAddChecksInput) {
  const { assertMldsa65PairForCommit, form, isTagDuplicate, setDuplicateTagError, validateWireguardInboundForCommit } = input
  const assertUniqueCommitTag = () => {
    const tag = form.getValues('tag') ?? ''
    if (!isTagDuplicate(tag)) return true
    setDuplicateTagError(tag)
    return false
  }
  const assertInboundCreateFields = async (draft: Inbound) => {
    if (!assertUniqueCommitTag()) return false
    const fields = inboundCreateFieldNames(draft, form)
    if (!(await form.trigger(fields, { shouldFocus: true }))) return false
    if (!(await assertMldsa65PairForCommit())) return false
    return validateWireguardInboundForCommit(draft)
  }
  return { assertUniqueCommitTag, assertInboundCreateFields }
}

type CreateCommitInboundDraftInput =
  Pick<ReturnType<typeof createInboundAddChecks>, 'assertInboundCreateFields'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 'assertNoPersistBlockingErrors' | 'profile' | 't' | 'updateXrayProfile'> &
  Pick<ReturnType<typeof useInboundStreamCommitGuard>, 'assertStreamFormsCommittable'> &
  Pick<ReturnType<typeof useInboundNavigationState>, 'draftInbound' | 'setSelected'> &
  Pick<ReturnType<typeof createInboundCloseActions>, 'finalizeDetailClose'> &
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'>

function isInboundDraftInManagedReality({ form, t }: CreateCommitInboundDraftInput): boolean {
  if (form.getValues('security') !== 'reality' || form.getValues('realityKeyMode') !== 'preset') return false
  toast.error(t('coreEditor.realityPresetMode.saveFirst'))
  return true
}

function createCommitInboundDraft(input: CreateCommitInboundDraftInput) {
  const commitAddInbound = () => commitNewInbound({
    ...input,
    isManagedReality: () => isInboundDraftInManagedReality(input),
    readWireguard: () => readInboundWireguardFields(input.form),
  })
  return { commitAddInbound }
}

type CreateInboundEditGuardInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useSelectedRealityPreset>, 'realityPresetId'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

function createInboundEditGuard(input: CreateInboundEditGuardInput) {
  const { form, realityPresetId, t } = input
  const assertInboundEditMode = () => {
    const reality = form.getValues('security') === 'reality'
    if (!reality || (form.getValues('realityKeyMode') === 'preset') === Boolean(realityPresetId)) return true
    toast.error(t('coreEditor.realityPresetMode.applyModeFirst'))
    return false
  }
  return { assertInboundEditMode }
}

type CreateReconcileCommittedInboundInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useInboundStreamFormReseeding>, 'syncSecurityFormFields' | 'syncTransportFormFields'>

function createReconcileCommittedInbound(input: CreateReconcileCommittedInboundInput) {
  const { form, syncSecurityFormFields, syncTransportFormFields } = input
  const syncCommittedInboundFields = (next: Inbound) => {
    if ('security' in next && next.security) form.setValue('security', next.security.type)
    if ('transport' in next && next.transport) form.setValue('transport', next.transport.type)
    if (next.protocol === 'vless') syncVlessFieldsFromInboundForm(form, next)
    syncSecurityFormFields(next)
    syncTransportFormFields(next)
  }
  return { syncCommittedInboundFields }
}

type CreateCommitInboundEditInput =
  Pick<ReturnType<typeof createInboundEditGuard>, 'assertInboundEditMode'> &
  Pick<ReturnType<typeof createMldsaCommitGuard>, 'assertMldsa65PairForCommit'> &
  Pick<ReturnType<typeof useInboundStreamCommitGuard>, 'assertStreamFormsCommittable'> &
  Pick<ReturnType<typeof createInboundAddChecks>, 'assertUniqueCommitTag'> &
  Pick<ReturnType<typeof useInboundNavigationState>, 'dialogMode' | 'selected'> &
  Pick<ReturnType<typeof createInboundCloseActions>, 'finalizeDetailClose'> &
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof createReconcileCommittedInbound>, 'syncCommittedInboundFields'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 'updateXrayProfile'> &
  Pick<ReturnType<typeof useWireguardCommitValidation>, 'validateWireguardInboundForCommit'>

function createCommitInboundEdit(input: CreateCommitInboundEditInput) {
  const commitEditInbound = () => commitEditedInbound({
    ...input,
    assertEditFields: inbound => triggerInboundEditFields(inbound, input.form, input.assertMldsa65PairForCommit),
    readCommitFields: () => readInboundCommitFields(input.form),
  })
  return { commitEditInbound }
}

type UseNormalizeHysteriaSecurityInput =
  Pick<ReturnType<typeof useInboundNavigationState>, 'detailOpen'> &
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'replaceEffectiveInbound'>

function useNormalizeHysteriaSecurity(input: UseNormalizeHysteriaSecurityInput) {
  const { detailOpen, form, inbound, replaceEffectiveInbound } = input
  // Hysteria requires TLS — upgrade legacy `none` when the inbound dialog is open.
  useEffect(() => {
    if (!detailOpen || !inbound || inbound.protocol !== 'hysteria') return
    if (inbound.security.type !== 'none') return
    const coerced = stripHysteriaInboundAuth(inbound)
    replaceEffectiveInbound(coerced)
    form.setValue('security', 'tls', { shouldValidate: false, shouldDirty: false })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only coerce when dialog opens / security is none
  }, [detailOpen, inbound])
}

type CreateInboundSocketOptionsInput =
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'replaceEffectiveInbound'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

function createInboundSocketOptions({ inbound, replaceEffectiveInbound, t }: CreateInboundSocketOptionsInput) {
  function patchInboundSockopt(next: Record<string, unknown> | undefined) {
    if (!inbound || inbound.protocol === 'unmanaged' || inbound.protocol === 'tun') return
    replaceEffectiveInbound(replaceInboundSockopt(inbound, next))
  }
  function renderInboundSockopt() {
    if (!inbound || inbound.protocol === 'unmanaged' || inbound.protocol === 'tun') return null
    const raw = (inbound as { streamAdvanced?: { sockopt?: Record<string, unknown> } }).streamAdvanced?.sockopt
    const value = isPlainRecord(raw) ? { ...raw } : undefined
    return <XrayStreamSockoptInboundAccordion accordionItemClassName={INBOUND_SECURITY_SUBACCORDION_ITEM_CLASS} value={value} onChange={patchInboundSockopt} t={t} />
  }
  return { patchInboundSockopt, renderInboundSockopt }
}

type CreateInboundPacketMaskOptionsInput =
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'replaceEffectiveInbound'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

function createInboundPacketMaskOptions(input: CreateInboundPacketMaskOptionsInput) {
  const { inbound, replaceEffectiveInbound, t } = input
  function patchInboundFinalmask(next: Record<string, unknown> | undefined) {
    if (!inbound || inbound.protocol === 'unmanaged' || inbound.protocol === 'tun') return
    replaceEffectiveInbound(replaceInboundFinalmask(inbound, next))
  }
  function renderInboundFinalmask() {
    if (!inbound || inbound.protocol === 'unmanaged' || inbound.protocol === 'tun') return null
    const raw = (inbound as { streamAdvanced?: { finalmask?: Record<string, unknown> } }).streamAdvanced?.finalmask
    const finalmaskValue = raw && typeof raw === 'object' && !Array.isArray(raw) ? ({ ...raw } as Record<string, unknown>) : undefined
    return <XrayStreamFinalmaskInboundAccordion accordionItemClassName={INBOUND_SECURITY_SUBACCORDION_ITEM_CLASS} value={finalmaskValue} onChange={patchInboundFinalmask} t={t} />
  }
  return { patchInboundFinalmask, renderInboundFinalmask }
}

type UseNormalizeVlessFlowInput =
  Pick<ReturnType<typeof useInboundNavigationState>, 'detailOpen'> &
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'patchInboundRef'> &
  Pick<ReturnType<typeof useVlessFlowProjection>, 'vlessStoredFlow'>

function useNormalizeVlessFlow(input: UseNormalizeVlessFlowInput) {
  const { detailOpen, form, inbound, patchInboundRef, vlessStoredFlow } = input
  useEffect(() => {
    if (!detailOpen || inbound?.protocol !== 'vless') return
    if (
      !vlessInboundFlowIncompatible({
        securityType: effectiveSecurityTypeForVlessInboundFlow(inbound, form.getValues('security')),
        transportType: effectiveTransportTypeForVlessInboundFlow(inbound),
        encryption: form.getValues('encryption'),
        flow: vlessStoredFlow,
      })
    ) {
      return
    }
    form.setValue('vlessFlow', '')
    patchInboundRef.current?.({ flow: '' } as Partial<Inbound>)
  }, [detailOpen, inbound, vlessStoredFlow, form])
}

type UseTunnelFieldPatchInput =
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'patchInbound'>

function useTunnelFieldPatch(input: UseTunnelFieldPatchInput) {
  const { inbound, patchInbound } = input
  const patchTunnelInboundFields = useCallback(
    (updates: TunnelPatchFields) => {
      if (!inbound || !isTunnelInboundProtocol(inbound.protocol)) return
      patchInbound(buildTunnelInboundPatch(inbound, updates))
    },
    [inbound],
  )
  return { patchTunnelInboundFields }
}

type UseTunnelMappingPersistenceInput =
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'patchInbound'>

function compileTunnelMappingRows(rows: TunnelPortMapRow[]): Record<string, string> {
  const portMap: Record<string, string> = {}
  for (const row of rows) {
    const listenPort = row.listenPort.trim()
    const target = row.target.trim()
    if (listenPort && target) portMap[listenPort] = target
  }
  return portMap
}

function useTunnelMappingPersistence({ inbound, patchInbound }: UseTunnelMappingPersistenceInput) {
  const persistTunnelPortMapRows = useCallback((rows: TunnelPortMapRow[]) => {
    if (!inbound || !isTunnelInboundProtocol(inbound.protocol)) return
    const portMap = compileTunnelMappingRows(rows)
    const protoPatch = inbound.protocol === 'dokodemo-door' ? ({ protocol: 'tunnel' as const } as Partial<Inbound>) : {}
    patchInbound({ ...protoPatch, portMap: Object.keys(portMap).length > 0 ? portMap : undefined } as Partial<Inbound>)
  }, [inbound])
  return { persistTunnelPortMapRows }
}

type UseTunnelMappingCommitInput =
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useTunnelMappingPersistence>, 'persistTunnelPortMapRows'> &
  Pick<ReturnType<typeof useTunnelPendingMappings>, 'setTunnelBlankPortMapRows' | 'tunnelBlankPortMapRowsRef'>

function pendingTunnelMapping(row: TunnelPortMapRow | undefined): TunnelPortMapRow | null {
  if (!row) return null
  const listenPort = row.listenPort.trim()
  const target = row.target.trim()
  return listenPort && target ? { listenPort, target } : null
}

function useTunnelMappingCommit({ inbound, persistTunnelPortMapRows, setTunnelBlankPortMapRows, tunnelBlankPortMapRowsRef }: UseTunnelMappingCommitInput) {
  const commitTunnelBlankPortMapSlot = useCallback((slotIndex: number) => {
    if (!inbound || !isTunnelInboundProtocol(inbound.protocol)) return
    const row = pendingTunnelMapping(tunnelBlankPortMapRowsRef.current[slotIndex])
    if (!row) return
    persistTunnelPortMapRows([...readTunnelPortMapRowsFromInbound(inbound), row])
    setTunnelBlankPortMapRows(previous => previous.filter((_, index) => index !== slotIndex))
  }, [inbound, persistTunnelPortMapRows])
  return { commitTunnelBlankPortMapSlot }
}

type UseHysteriaFieldPatchInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'patchInbound'>

function useHysteriaFieldPatch(input: UseHysteriaFieldPatchInput) {
  const { form, inbound, patchInbound } = input
  const patchHysteriaServerSettings = useCallback(
    (patch: HysteriaServerPatch) => {
      if (!inbound || inbound.protocol !== 'hysteria' || inbound.transport.type !== 'hysteria') return
      patchInbound(buildHysteriaInboundPatch(inbound, inbound.transport, patch))
    },
    [inbound],
  )
  const hysteriaMasqueradeType = form.watch('hysteriaMasqueradeType')
  return { patchHysteriaServerSettings, hysteriaMasqueradeType }
}

type UseInboundSniffingEditorInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'patchInbound'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

function useInboundSniffingEditor(input: UseInboundSniffingEditorInput) {
  const { form, inbound, patchInbound, t } = input
  const sniffingEnabledValue = form.watch('sniffingEnabled')
  const isSniffingEnabled = sniffingEnabledValue === 'true'
  const currentSniffing = inbound && inbound.protocol !== 'unmanaged' && 'sniffing' in inbound ? inbound.sniffing : undefined
  const sniffingFields = (
    <InboundSniffingFields form={form} enabled={isSniffingEnabled} current={currentSniffing}
      patchInbound={patchInbound} t={t} itemClassName={INBOUND_SECURITY_SUBACCORDION_ITEM_CLASS} />
  )
  return { sniffingEnabledValue, isSniffingEnabled, currentSniffing, sniffingFields }
}

type CreateShadowsocksPasswordCommitInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'patchInbound'> &
  Pick<ReturnType<typeof useInboundCredentialUiState>, 'setShadowsocksPasswordJustGenerated'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

function createShadowsocksPasswordCommit(input: CreateShadowsocksPasswordCommitInput) {
  const { form, patchInbound, setShadowsocksPasswordJustGenerated, t } = input
  const saveGeneratedShadowsocksPassword = (method: ShadowsocksMethod, password: string) => {
    form.setValue('shadowsocksPassword', password)
    patchInbound({ password, method } as Partial<Inbound>)
    setShadowsocksPasswordJustGenerated(true)
    toast.success(t('coreConfigModal.shadowsocksPasswordGenerated'))
  }
  return { saveGeneratedShadowsocksPassword }
}

type CreateShadowsocksPasswordGeneratorInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof createShadowsocksPasswordCommit>, 'saveGeneratedShadowsocksPassword'> &
  Pick<ReturnType<typeof useInboundCredentialUiState>, 'setIsGeneratingShadowsocksPassword'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

function generateShadowsocksPasswordForInbound(input: CreateShadowsocksPasswordGeneratorInput): void {
  const { form, saveGeneratedShadowsocksPassword, setIsGeneratingShadowsocksPassword, t } = input
  const fail = () => toast.error(t('coreConfigModal.shadowsocksPasswordGenerationFailed'))
  const method = form.getValues('shadowsocksMethod')
  if (!canGenerateShadowsocksPassword(method)) {
    fail()
    return
  }
  setIsGeneratingShadowsocksPassword(true)
  try {
    const result = generateShadowsocksPassword(method)
    if (result) saveGeneratedShadowsocksPassword(method as ShadowsocksMethod, result.password)
    else fail()
  } catch {
    fail()
  } finally {
    setIsGeneratingShadowsocksPassword(false)
  }
}

function createShadowsocksPasswordGenerator(input: CreateShadowsocksPasswordGeneratorInput) {
  return { generateInboundShadowsocksPassword: () => generateShadowsocksPasswordForInbound(input) }
}

type CreateVlessEditorActionsInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'patchInbound'> &
  Pick<ReturnType<typeof useInboundCredentialUiState>, 'setVlessAdvancedOpen' | 'setVlessAdvancedSeed' | 'setVlessDecryptionJustGenerated'>

function createVlessEditorActions(input: CreateVlessEditorActionsInput) {
  const { form, patchInbound, setVlessAdvancedOpen, setVlessAdvancedSeed, setVlessDecryptionJustGenerated } = input
  const openInboundVlessGenerator = () => {
    const method = vlessInboundEncryptionMethodForForm({
      protocol: 'vless',
      encryption: form.getValues('encryption') ?? '',
    })
    setVlessAdvancedSeed(buildVlessGenerationOptionsFromInboundForm(method))
    setVlessAdvancedOpen(true)
  }
  const clearInboundVlessEncryption = () => {
    form.setValue('encryption', 'none')
    form.setValue('decryption', '')
    form.setValue('vlessEncryptionMethod', 'none')
    setVlessDecryptionJustGenerated(false)
    patchInbound({ encryption: 'none', decryption: '' } as Partial<Inbound>)
  }
  return { openInboundVlessGenerator, clearInboundVlessEncryption }
}

type CreateInboundSecurityPatchInput =
  Pick<ReturnType<typeof useEffectiveInboundSelection>, 'inbound'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'patchInbound'>

function createInboundSecurityPatch(input: CreateInboundSecurityPatchInput) {
  const { inbound, patchInbound } = input
  const patchSecurity = (patch: Record<string, unknown>) => {
    const security = inbound ? getInboundSecurityRecord(inbound) : null
    if (!security) return
    const merged = { ...security, ...patch } as Record<string, unknown>
    if ('verifyPeerCertByName' in merged) {
      const names = coerceVerifyPeerCertByNameList(merged.verifyPeerCertByName)
      if (names === undefined) delete merged.verifyPeerCertByName
      else merged.verifyPeerCertByName = names
    }
    patchInbound({ security: merged } as Partial<Inbound>)
  }
  return { patchSecurity }
}

type CreateRealityKeyGeneratorInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof createInboundSecurityPatch>, 'patchSecurity'> &
  Pick<ReturnType<typeof useRealityFormRevalidation>, 'revalidateRealityInboundForm'> &
  Pick<ReturnType<typeof useInboundCredentialUiState>, 'setIsGeneratingRealityKeyPair'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

function applyGeneratedInboundSecurityMaterial(
  input: Pick<CreateRealityKeyGeneratorInput, 'form' | 'patchSecurity' | 'revalidateRealityInboundForm'>,
  values: Record<string, string>,
): void {
  for (const [key, value] of Object.entries(values)) input.form.setValue(securityFieldName(key), value)
  input.patchSecurity(values)
  input.revalidateRealityInboundForm()
}

function createRealityKeyGenerator(input: CreateRealityKeyGeneratorInput) {
  const { setIsGeneratingRealityKeyPair, t } = input
  const generateRealityKeys = async () => {
    try {
      setIsGeneratingRealityKeyPair(true)
      const { publicKey, privateKey } = generateRealityKeyPair()
      applyGeneratedInboundSecurityMaterial(input, { publicKey, privateKey })
      toast.success(t('coreConfigModal.keyPairGenerated'))
    } catch {
      toast.error(t('coreConfigModal.keyPairGenerationFailed'))
    } finally {
      setIsGeneratingRealityKeyPair(false)
    }
  }
  return { generateRealityKeys }
}

type CreateRealityShortIdGeneratorInput =
  Pick<ReturnType<typeof useInboundProtocolChoices>, 'caps'> &
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof createInboundSecurityPatch>, 'patchSecurity'> &
  Pick<ReturnType<typeof useRealityFormRevalidation>, 'revalidateRealityInboundForm'> &
  Pick<ReturnType<typeof useInboundCredentialUiState>, 'setIsGeneratingRealityShortId'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

async function generateInboundShortId(input: CreateRealityShortIdGeneratorInput): Promise<void> {
  const { caps, form, patchSecurity, revalidateRealityInboundForm, setIsGeneratingRealityShortId, t } = input
  try {
    setIsGeneratingRealityShortId(true)
    const updated = makeRealityShortIdUpdate(caps, form, generateRealityShortId())
    form.setValue(updated.fieldName, updated.text)
    patchSecurity({ [updated.key]: updated.patchValue() })
    revalidateRealityInboundForm()
    toast.success(t('coreConfigModal.shortIdGenerated'))
  } catch {
    toast.error(t('coreConfigModal.shortIdGenerationFailed'))
  } finally {
    setIsGeneratingRealityShortId(false)
  }
}

function createRealityShortIdGenerator(input: CreateRealityShortIdGeneratorInput) {
  return { generateShortId: () => generateInboundShortId(input) }
}

type CreateRealityMldsaGeneratorInput =
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof createInboundSecurityPatch>, 'patchSecurity'> &
  Pick<ReturnType<typeof useRealityFormRevalidation>, 'revalidateRealityInboundForm'> &
  Pick<ReturnType<typeof useInboundCredentialUiState>, 'setIsGeneratingMldsa65'> &
  Pick<ReturnType<typeof useInboundWorkspace>, 't'>

async function generateInboundMldsa65(input: CreateRealityMldsaGeneratorInput): Promise<void> {
  const { setIsGeneratingMldsa65, t } = input
  try {
    setIsGeneratingMldsa65(true)
    const { seed, verify } = await generateMldsa65Keys()
    applyGeneratedInboundSecurityMaterial(input, { mldsa65Seed: seed, mldsa65Verify: verify })
    toast.success(t('coreConfigModal.mldsa65Generated'))
  } catch (error) {
    const message = error instanceof Error ? error.message : t('coreConfigModal.mldsa65GenerationFailed', { defaultValue: 'Failed to generate ML-DSA-65 keys' })
    toast.error(message)
  } finally {
    setIsGeneratingMldsa65(false)
  }
}

function createRealityMldsaGenerator(input: CreateRealityMldsaGeneratorInput) {
  return { handleGenerateMldsa65: () => generateInboundMldsa65(input) }
}

type CreateInboundTlsCertificatePatchInput =
  Pick<ReturnType<typeof useStoredInboundSecurity>, 'inboundSecurity' | 'inboundSecurityType'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'patchInbound'>

function createInboundTlsCertificatePatch(input: CreateInboundTlsCertificatePatchInput) {
  const { inboundSecurity, inboundSecurityType, patchInbound } = input
  const setTlsCertificates = (next: TlsCertificateUiItem[]) => {
    if (!inboundSecurity || inboundSecurityType !== 'tls') return
    const merged = { ...inboundSecurity } as Record<string, unknown>
    if (next.length === 0) delete merged.certificates
    else merged.certificates = next.map(tlsCertificateFromForm)
    patchInbound({ security: merged as Security } as Partial<Inbound>)
  }
  return { setTlsCertificates }
}

type CreateInboundEchActionsInput =
  Pick<ReturnType<typeof useInboundCredentialUiState>, 'echUsageOption'> &
  Pick<ReturnType<typeof useInboundFormInstance>, 'form'> &
  Pick<ReturnType<typeof useStoredInboundSecurity>, 'inboundSecurity' | 'inboundSecurityType'> &
  Pick<ReturnType<typeof useInboundPatchActions>, 'patchInbound'>

function createInboundEchActions(input: CreateInboundEchActionsInput) {
  const { echUsageOption, form, inboundSecurity, inboundSecurityType, patchInbound } = input
  const applyTlsEchPatch = (patch: TlsEchFormPatch) => {
    if (inboundSecurityType !== 'tls') return
    const security = mergeTlsEchPatch((inboundSecurity ?? {}) as Record<string, unknown>, patch)
    patchInbound({ security: security as Security } as Partial<Inbound>)
  }
  const handleGenerateEchCertificate = () => {
    const serverKeys = mutateBase64Seed(DEFAULT_ECH_SERVER_KEY)
    const configList = mutateBase64Seed(DEFAULT_ECH_CONFIG)
    const forceQuery = echUsageOption === 'required' ? 'full' : echUsageOption === 'preferred' ? 'half' : ''
    form.setValue(securityFieldName('echServerKeys'), serverKeys)
    form.setValue(securityFieldName('echConfigList'), configList)
    form.setValue(securityFieldName('echForceQuery'), forceQuery)
    applyTlsEchPatch({ echServerKeys: serverKeys, echConfigList: configList, echForceQuery: forceQuery })
  }
  return { applyTlsEchPatch, handleGenerateEchCertificate }
}

function useInboundDraftFoundation(props: XrayInboundsSectionProps) {
  const inboundWorkspace = useInboundWorkspace()
  const inboundNavigationState = useInboundNavigationState()
  const inboundCredentialUiState = useInboundCredentialUiState()
  const xhttpSessionTableMode = useXhttpSessionTableMode(inboundNavigationState)
  const tunnelPendingMappings = useTunnelPendingMappings()
  const effectiveInboundSelection = useEffectiveInboundSelection({ ...inboundNavigationState, ...inboundWorkspace })
  const inboundPatchActions = useInboundPatchActions({ ...inboundNavigationState, ...effectiveInboundSelection, ...inboundWorkspace })
  const inboundProtocolChoices = useInboundProtocolChoices(effectiveInboundSelection)
  const inboundStreamChoices = useInboundStreamChoices({ ...inboundProtocolChoices, ...effectiveInboundSelection })
  const selectedRealityPreset = useSelectedRealityPreset({ ...inboundWorkspace, ...inboundNavigationState })
  const inboundFormInstance = useInboundFormInstance({ ...inboundProtocolChoices, ...inboundWorkspace })
  return {
    ...props, ...inboundWorkspace, ...inboundNavigationState, ...inboundCredentialUiState,
    ...xhttpSessionTableMode, ...tunnelPendingMappings, ...effectiveInboundSelection, ...inboundPatchActions,
    ...inboundProtocolChoices, ...inboundStreamChoices, ...selectedRealityPreset, ...inboundFormInstance
  }
}

function useInboundFormController(context: ReturnType<typeof useInboundDraftFoundation>) {
  const realityFormRevalidation = useRealityFormRevalidation(context)
  const tunnelFormReseeding = useTunnelFormReseeding(context)
  const tunFormReseeding = useTunFormReseeding(context)
  const wireguardFormReseeding = useWireguardFormReseeding(context)
  const selectedProfileReferences = useSelectedProfileReferences(context)
  useHydrateInboundForm({ ...context, ...selectedProfileReferences })
  useClearUnselectedTunnelRows({ ...context, ...selectedProfileReferences })
  const generatedInboundTag = useGeneratedInboundTag(context)
  const inboundTable = useInboundTable(context)
  const inboundDraftCreation = useInboundDraftCreation(context)
  const inboundStreamFormReseeding = useInboundStreamFormReseeding(context)
  return {
    ...context, ...realityFormRevalidation, ...tunnelFormReseeding, ...tunFormReseeding,
    ...wireguardFormReseeding, ...selectedProfileReferences, ...generatedInboundTag, ...inboundTable,
    ...inboundDraftCreation, ...inboundStreamFormReseeding
  }
}

function useInboundSecurityPanelContext(context: ReturnType<typeof useInboundFormController>) {
  const stored = useStoredInboundSecurity(context)
  const vless = useVlessFlowProjection(context)
  const tls = useInboundTlsCatalog({ ...context, ...stored })
  const fields = useSecurityFieldConfiguration({ ...context, ...stored })
  const layout = useSecurityPanelLayout({ ...stored, ...fields })
  return { ...context, ...stored, ...vless, ...tls, ...fields, ...layout }
}

function useInboundProtocolPanels(form: ReturnType<typeof useInboundFormController>) {
  const context = useInboundSecurityPanelContext(form)
  const stored = useStoredInboundTransport(context)
  const streamDiagnostics = useInboundStreamDiagnostics(context)
  const padding = useXhttpPaddingState(stored)
  const fields = useTransportFieldConfiguration({ ...context, ...stored })
  const layout = useTransportPanelLayout({ ...context, ...stored, ...fields })
  const fallbacks = useInboundFallbackPanel({ ...context, ...stored })
  const transportMutation = useTransportPatchAction(context)
  const xhttp = useXhttpMetadataWrites({ ...stored, ...transportMutation, ...padding })
  useMaintainXhttpMetadata({ ...stored, ...transportMutation, ...xhttp, ...padding })
  return { ...context, ...stored, ...streamDiagnostics, ...padding, ...fields, ...layout, ...fallbacks, ...transportMutation, ...xhttp }
}

function useInboundCommitPrerequisites(context: ReturnType<typeof useInboundProtocolPanels>) {
  const close = createInboundCloseActions(context)
  const tags = useInboundTagValidation(context)
  const wireguard = useWireguardCommitValidation(context)
  const stream = useInboundStreamCommitGuard(context)
  const mldsa = createMldsaCommitGuard(context)
  const addChecks = createInboundAddChecks({ ...mldsa, ...context, ...tags, ...wireguard })
  return { ...context, ...close, ...tags, ...wireguard, ...stream, ...mldsa, ...addChecks }
}

function useInboundPersistence(panels: ReturnType<typeof useInboundProtocolPanels>) {
  const context = useInboundCommitPrerequisites(panels)
  const add = createCommitInboundDraft(context)
  const editGuard = createInboundEditGuard(context)
  const reconcile = createReconcileCommittedInbound(context)
  const edit = createCommitInboundEdit({ ...context, ...editGuard, ...reconcile })
  useNormalizeHysteriaSecurity(context)
  const socketOptions = createInboundSocketOptions(context)
  const packetMask = createInboundPacketMaskOptions(context)
  useNormalizeVlessFlow(context)
  return { ...context, ...add, ...editGuard, ...reconcile, ...edit, ...socketOptions, ...packetMask }
}

function useInboundSpecialProtocolActions(context: ReturnType<typeof useInboundPersistence>) {
  const tunnelFields = useTunnelFieldPatch(context)
  const mapping = useTunnelMappingPersistence(context)
  const commitMapping = useTunnelMappingCommit({ ...context, ...mapping })
  const hysteria = useHysteriaFieldPatch(context)
  const sniffing = useInboundSniffingEditor(context)
  const passwordCommit = createShadowsocksPasswordCommit(context)
  const passwordGenerator = createShadowsocksPasswordGenerator({ ...context, ...passwordCommit })
  const vless = createVlessEditorActions(context)
  return { ...context, ...tunnelFields, ...mapping, ...commitMapping, ...hysteria, ...sniffing, ...passwordCommit, ...passwordGenerator, ...vless }
}

function useInboundProtocolActions(persistence: ReturnType<typeof useInboundPersistence>) {
  const special = useInboundSpecialProtocolActions(persistence)
  const context = { ...special, ...createInboundSecurityPatch(special) }
  const keys = createRealityKeyGenerator(context)
  const shortId = createRealityShortIdGenerator(context)
  const mldsa = createRealityMldsaGenerator(context)
  const certificates = createInboundTlsCertificatePatch(context)
  const ech = createInboundEchActions(context)
  return { ...context, ...keys, ...shortId, ...mldsa, ...certificates, ...ech }
}

function useXrayInboundSectionModel(props: XrayInboundsSectionProps) {
  const foundation = useInboundDraftFoundation(props)
  const form = useInboundFormController(foundation)
  const panels = useInboundProtocolPanels(form)
  const persistence = useInboundPersistence(panels)
  const controller = useInboundProtocolActions(persistence)
  if (!controller.profile) return null
  return { ...controller, profile: controller.profile }
}

type InboundViewProps = { model: NonNullable<ReturnType<typeof useXrayInboundSectionModel>> }

export function XrayInboundsSection(props: XrayInboundsSectionProps) {
  const model = useXrayInboundSectionModel(props)
  if (!model) return null
  return (
    <div className="space-y-6">
      <InboundList model={model} />
      <InboundDetail model={model} />
      <InboundSupportingDialogs model={model} />
    </div>
  )
}

function InboundTagControl({ model, field, fieldState }: InboundViewProps & { field: ControllerRenderProps<InboundDialogFormValues, 'tag'>; fieldState: ControllerFieldState }) {
  const { form, isTagDuplicate, patchInbound, setDuplicateTagError, setIsTagAutoGenerated, t } = model
  return (
<FormItem>
  <FormLabel>{t('coreEditor.field.tag', { defaultValue: 'Tag' })}</FormLabel>
  <FormControl>
    <Input
      {...field}
      className="h-10"
      isError={!!fieldState.error}
      onChange={e => {
        const v = e.target.value
        field.onChange(v)
        setIsTagAutoGenerated(false)
        if (isTagDuplicate(v)) {
          setDuplicateTagError(v)
          return
        }
        form.clearErrors('tag')
        patchInbound({ tag: v })
      }}
    />
  </FormControl>
  <FormMessage />
</FormItem>
)
}

function InboundTagField({ model }: InboundViewProps) {
  const { form } = model
  return (
    <FormField
      control={form.control}
      name="tag"
      render={({ field, fieldState }) => (
          <InboundTagControl model={model} field={field} fieldState={fieldState} />
        )}
    />
  )
}

function syncProtocolResetFields(form: InboundForm, next: Inbound): void {
  form.setValue('protocol', next.protocol)
  form.setValue('tag', next.tag ?? '')
  form.setValue('listen', 'listen' in next ? listenAddressForForm(next.listen) : '')
  form.setValue('port', 'port' in next && next.port !== undefined ? String(next.port) : '')
  syncVlessFieldsFromInboundForm(form, next)
  form.setValue('shadowsocksMethod', shadowsocksMethodFormValue(next))
  form.setValue('shadowsocksPassword', shadowsocksPasswordFormValue(next))
  form.setValue('shadowsocksNetwork', shadowsocksNetworkFormValue(next))
}

function replaceInboundProtocol(model: InboundEditorView, inbound: Inbound, value: string): void {
  const protocol = value as Parameters<typeof rebuildInboundProtocol>[1]
  const next = rebuildInboundProtocol(inbound, protocol)
  model.replaceEffectiveInbound(next)
  syncProtocolResetFields(model.form, next)
  model.setShadowsocksPasswordJustGenerated(false)
  model.setVlessDecryptionJustGenerated(false)
  model.form.setValue('transport', 'transport' in next && next.transport ? next.transport.type : 'tcp')
  model.form.setValue('security', 'security' in next && next.security ? next.security.type : 'none')
  syncInboundDetailedForms(model, next)
}

type InboundProtocolControlProps = InboundViewProps & {
  value: string
  invalid: boolean
  onChange: (value: string) => void
}

function InboundProtocolControl({ model, value, invalid, onChange }: InboundProtocolControlProps) {
  const { t, protocolSelectOptions } = model
  return (
    <FormItem>
      <FormLabel>{t('coreEditor.field.protocol', { defaultValue: 'Protocol' })}</FormLabel>
      <Select dir="ltr" value={value} onValueChange={onChange}>
        <FormControl className={cn(invalid && 'border-destructive')}>
          <SelectTrigger className="h-10 py-2" dir="ltr">
            <SelectValue />
          </SelectTrigger>
        </FormControl>
        <SelectContent dir="ltr">
          {protocolSelectOptions.map(protocol => (
            <SelectItem key={protocol} value={protocol}>{formatInboundProtocolForUi(protocol, t)}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

function InboundProtocolField({ model }: InboundViewProps) {
  const { form, inbound } = model
  if (!inbound) return null
  return (
    <FormField control={form.control} name="protocol" render={({ field, fieldState }) => (
      <InboundProtocolControl model={model} value={field.value} invalid={!!fieldState.error} onChange={value => {
        field.onChange(value)
        replaceInboundProtocol(model, inbound, value)
      }} />
    )} />
  )
}

function InboundListenField({ model }: InboundViewProps) {
  const {
    form, patchInbound, t,
  } = model
  return (
    <FormField
      control={form.control}
      name="listen"
      render={({ field }) => (
        <FormItem>
          <FormLabel>{t('coreEditor.field.listen', { defaultValue: 'Listen' })}</FormLabel>
          <FormControl>
            <Input
              {...field}
              className="h-10"
              dir="ltr"
              placeholder="0.0.0.0"
              onChange={e => {
                const v = e.target.value
                field.onChange(v)
                if (!shouldPersistInboundListen(v)) patchInbound({ listen: undefined } as Partial<Inbound>)
                else patchInbound({ listen: v.trim() })
              }}
            />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

type InboundPortMode = 'stream' | 'special' | 'tunnel'

function parseInboundPortFormValue(value: string, wireguard: boolean): InboundPort | undefined {
  if (value.trim() === '') return undefined
  if (wireguard) return parseWireguardInboundPort(value) ?? value
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : value
}

type InboundPortControlProps = InboundViewProps & {
  mode: InboundPortMode
  wireguard: boolean
  field: ControllerRenderProps<InboundDialogFormValues, 'port'>
  invalid: boolean
}

function applyInboundPortField(props: InboundPortControlProps, value: string): void {
  props.field.onChange(value)
  if (props.mode === 'stream') props.model.setIsPortAutoGenerated(false)
  const port = parseInboundPortFormValue(value, props.wireguard)
  props.model.patchInbound({ port } as Partial<Inbound>)
}

function generateInboundPortField(props: InboundPortControlProps): void {
  const port = randomInboundPort(props.model.profile)
  props.field.onChange(String(port))
  if (props.mode === 'stream') props.model.setIsPortAutoGenerated(false)
  props.model.patchInbound({ port } as Partial<Inbound>)
}

function InboundPortControl(props: InboundPortControlProps) {
  const { field, invalid, mode, model, wireguard } = props
  const { t, streamFieldIssues } = model
  return (
    <FormItem>
      <FormLabel>{t('coreEditor.field.port', { defaultValue: 'Port' })}</FormLabel>
      <FormControl>
        <div className="relative">
          <Input {...field} className="h-10 pr-10" dir="ltr" isError={invalid}
            placeholder={wireguard ? '51820' : '443 or 1000-2000,444'}
            onChange={event => applyInboundPortField(props, event.target.value)}
          />
          <Button type="button" variant="ghost" size="sm" className="absolute top-0 right-0 h-10 px-3 hover:bg-transparent"
            onClick={() => generateInboundPortField(props)}
            title={t('coreEditor.inbound.randomPort', { defaultValue: 'Generate random port' })}
          >
            <Dices className="text-muted-foreground h-4 w-4" />
          </Button>
        </div>
      </FormControl>
      <FormMessage />
      {mode === 'stream' && <FieldMessages issues={streamFieldIssues} field="port" />}
    </FormItem>
  )
}

function InboundPortField({ model, mode, wireguard = false }: InboundViewProps & { mode: InboundPortMode; wireguard?: boolean }) {
  return <FormField control={model.form.control} name="port" render={({ field, fieldState }) => (
    <InboundPortControl model={model} mode={mode} wireguard={wireguard} field={field} invalid={!!fieldState.error} />
  )} />
}

function StreamInboundPortField({ model }: InboundViewProps) {
  return <InboundPortField model={model} mode="stream" />
}

function VlessInboundEncryptionControl({ model, field, fieldState }: InboundViewProps & { field: ControllerRenderProps<InboundDialogFormValues, 'encryption'>; fieldState: ControllerFieldState }) {
  const { form, patchInbound, setVlessDecryptionJustGenerated, t } = model
  return (
    <FormItem className="sm:col-span-2">
      <FormLabel className="text-muted-foreground text-xs font-semibold tracking-wide">{t('coreConfigModal.encryption', { defaultValue: 'Encryption' })}</FormLabel>
      <FormControl>
        <Input
          {...field}
          dir="ltr"
          className="h-10 text-xs"
          isError={!!fieldState.error}
          placeholder="none (VLESS inbound; use TLS/REALITY for transport security)"
          onChange={e => {
            const v = e.target.value.trim() === '' ? 'none' : e.target.value
            field.onChange(v)
            setVlessDecryptionJustGenerated(false)
            const parsed = parseVlessEncryptionMethodTokenFromString(v)
            if (parsed !== null) form.setValue('vlessEncryptionMethod', parsed)
            patchInbound({ encryption: v })
          }}
        />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function VlessInboundDecryptionControl({ model, field }: InboundViewProps & { field: ControllerRenderProps<InboundDialogFormValues, 'decryption'> }) {
  const { patchInbound, setVlessDecryptionJustGenerated, streamFieldIssues, t } = model
  return (
    <FormItem className="sm:col-span-2">
      <FormLabel className="text-muted-foreground text-xs font-semibold tracking-wide">{t('coreEditor.field.decryption', { defaultValue: 'Decryption' })}</FormLabel>
      <FormControl>
        <Input
          {...field}
          dir="ltr"
          className="h-10 text-xs"
          placeholder="Optional decryption / flow token (see Xray VLESS inbound docs)"
          onChange={e => {
            const v = e.target.value
            field.onChange(v)
            setVlessDecryptionJustGenerated(false)
            patchInbound({ decryption: v })
          }}
        />
      </FormControl>
      <FormMessage />
      <FieldMessages issues={streamFieldIssues} field="decryption" />
      {streamFieldIssues.some(issue => issue.field === 'decryption') && (
        <p className="text-muted-foreground text-xs">
          {t('coreEditor.xdrive.decryptionHint', { defaultValue: 'Use the VLESS Encryption button below to generate a matching encryption and decryption pair.' })}
        </p>
      )}
    </FormItem>
  )
}

function VlessInboundEncryptionFields({ model }: InboundViewProps) {
  const { clearInboundVlessEncryption, form, inbound, openInboundVlessGenerator, t, vlessDecryptionJustGenerated, watchedVlessEncryption } = model
  if (!(inbound && inbound.protocol !== 'unmanaged' && inbound.protocol !== 'wireguard' && 'transport' in inbound && 'security' in inbound)) return null
  return (
    <>
      {inbound.protocol === 'vless' && (
        <FormField
          control={form.control}
          name="encryption"
          render={({ field, fieldState }) => (
          <VlessInboundEncryptionControl model={model} field={field} fieldState={fieldState} />
        )}
        />
      )}
      {inbound.protocol === 'vless' && (
        <FormField
          control={form.control}
          name="decryption"
          render={({ field }) => (
          <VlessInboundDecryptionControl model={model} field={field} />
        )}
        />
      )}
      {inbound.protocol === 'vless' && (
        <div className="flex flex-col gap-2 sm:col-span-2 sm:flex-row">
          <LoaderButton type="button" onClick={openInboundVlessGenerator} className="h-10 w-full flex-1 text-sm font-medium transition-all hover:shadow-md sm:h-11" isLoading={false}>
            <span className="flex items-center gap-2 truncate">
              {vlessDecryptionJustGenerated && <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-green-500 ring-2 ring-green-500/20" />}
              {t('coreConfigModal.generateVLESSEncryption')}
            </span>
          </LoaderButton>
          {vlessInboundEncryptionEnabled(watchedVlessEncryption) && (
            <Button
              type="button"
              variant="outline"
              className="h-10 w-full shrink-0 text-sm font-medium sm:h-11 sm:w-auto"
              onClick={clearInboundVlessEncryption}
              title={t('coreConfigModal.clearVLESSEncryption', { defaultValue: 'Remove encryption' })}
            >
              <Trash2 className="size-4 text-red-500" />
              {t('coreConfigModal.clearVLESSEncryption', { defaultValue: 'Remove encryption' })}
            </Button>
          )}
        </div>
      )}
    </>
  )
}

type ShadowsocksControlProps = InboundViewProps & { value: string; onChange: (value: string) => void }

function setShadowsocksInboundMethod(model: InboundEditorView, value: string): void {
  model.setShadowsocksPasswordJustGenerated(false)
  const method = value as ShadowsocksMethod
  if (canGenerateShadowsocksPassword(value)) {
    model.patchInbound({ method } as Partial<Inbound>)
    return
  }
  model.form.setValue('shadowsocksPassword', '')
  model.patchInbound({ method, password: undefined } as Partial<Inbound>)
}

function ShadowsocksMethodControl({ model, value, onChange }: ShadowsocksControlProps) {
  const allowImported = !isDisallowedShadowsocksMethod(value) && !CORE_EDITOR_SHADOWSOCKS_ENCRYPTION_METHODS.some(method => method.value === value)
  return (
    <FormItem>
      <FormLabel className="text-muted-foreground text-xs font-semibold tracking-wide">
        {model.t('coreConfigModal.shadowsocksEncryptionMethod', { defaultValue: 'Encryption Method' })}
      </FormLabel>
      <Select dir="ltr" value={value} onValueChange={next => {
        onChange(next)
        setShadowsocksInboundMethod(model, next)
      }}>
        <FormControl><SelectTrigger className="h-10 py-2"><SelectValue /></SelectTrigger></FormControl>
        <SelectContent dir="ltr">
          {allowImported && <SelectItem value={value}>{value}</SelectItem>}
          {CORE_EDITOR_SHADOWSOCKS_ENCRYPTION_METHODS.map(method => (
            <SelectItem key={method.value} value={method.value}>{method.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

function ShadowsocksNetworkControl({ model, value, onChange }: ShadowsocksControlProps) {
  return (
    <FormItem className="min-w-0">
      <FormLabel className="text-muted-foreground text-xs font-semibold tracking-wide">{model.t('coreEditor.inbound.shadowsocks.network')}</FormLabel>
      <Select dir="ltr" value={normalizeTunnelNetworkForKit(value)} onValueChange={choice => {
        const network = normalizeTunnelNetworkForKit(choice)
        onChange(network)
        model.patchInbound({ network } as Partial<Inbound>)
      }}>
        <FormControl><SelectTrigger className="h-10 w-full min-w-0 py-2"><SelectValue /></SelectTrigger></FormControl>
        <SelectContent dir="ltr">
          <SelectItem value="tcp">TCP</SelectItem>
          <SelectItem value="udp">UDP</SelectItem>
          <SelectItem value="tcp,udp">TCP,UDP</SelectItem>
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

function ShadowsocksPasswordControl({ model, value, onChange }: ShadowsocksControlProps) {
  return (
    <FormItem className="w-full min-w-0 sm:col-span-2">
      <FormLabel className="text-muted-foreground text-xs font-semibold tracking-wide">{model.t('coreConfigModal.shadowsocksPassword')}</FormLabel>
      <FormControl>
        <PasswordInput dir="ltr" autoComplete="new-password" className="h-10 w-full" value={value} onChange={event => {
          const password = event.target.value
          onChange(password)
          model.setShadowsocksPasswordJustGenerated(false)
          model.patchInbound({ password } as Partial<Inbound>)
        }} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function ShadowsocksPasswordFields({ model }: InboundViewProps) {
  const { form, generateInboundShadowsocksPassword, isGeneratingShadowsocksPassword, shadowsocksPasswordJustGenerated, t } = model
  if (!canGenerateShadowsocksPassword(form.watch('shadowsocksMethod'))) return null
  return (
    <>
      <FormField control={form.control} name="shadowsocksPassword" render={({ field }) => (
        <ShadowsocksPasswordControl model={model} value={field.value} onChange={field.onChange} />
      )} />
      <div className="sm:col-span-2">
        <LoaderButton type="button" onClick={generateInboundShadowsocksPassword}
          className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11"
          isLoading={isGeneratingShadowsocksPassword} loadingText={t('coreConfigModal.generatingShadowsocksPassword')}
        >
          <span className="flex items-center gap-2 truncate">
            {shadowsocksPasswordJustGenerated && <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-green-500 ring-2 ring-green-500/20" />}
            {t('coreConfigModal.generateShadowsocksPassword')}
          </span>
        </LoaderButton>
      </div>
    </>
  )
}

function ShadowsocksInboundSettings({ model }: InboundViewProps) {
  if (model.inbound?.protocol !== 'shadowsocks') return null
  return (
    <>
      <FormField control={model.form.control} name="shadowsocksMethod" render={({ field }) => (
        <ShadowsocksMethodControl model={model} value={field.value} onChange={field.onChange} />
      )} />
      <FormField control={model.form.control} name="shadowsocksNetwork" render={({ field }) => (
        <ShadowsocksNetworkControl model={model} value={field.value} onChange={field.onChange} />
      )} />
      <ShadowsocksPasswordFields model={model} />
    </>
  )
}

function InboundTransportHeading({ model }: InboundViewProps) {
  const {
    showTransportSection, t,
  } = model
  return (
    <>
      {showTransportSection ? <Separator className="my-2 sm:col-span-2" /> : null}
      {showTransportSection ? (
        <div className="mb-1 flex items-center gap-2 sm:col-span-2">
          <Cable className="text-muted-foreground h-3.5 w-3.5 shrink-0" aria-hidden />
          <h3 className="text-sm font-semibold">{t('coreEditor.inbound.transportSection', { defaultValue: 'Transport' })}</h3>
        </div>
      ) : null}
    </>
  )
}

type InboundEditorView = InboundViewProps['model']
type StreamChoice = 'transport' | 'security'
type StreamChoiceProps = {
  label: string
  value: string
  onChange: (value: string) => void
  options: readonly string[]
  field: StreamChoice
  issues?: readonly StreamFieldIssue[]
}

function syncChangedInboundProtocolFields(form: InboundForm, next: Inbound): void {
  if (next.protocol === 'vless') syncVlessFieldsFromInboundForm(form, next)
  if (next.protocol !== 'shadowsocks') return
  form.setValue('shadowsocksMethod', shadowsocksMethodFormValue(next))
  form.setValue('shadowsocksPassword', shadowsocksPasswordFormValue(next))
  form.setValue('shadowsocksNetwork', shadowsocksNetworkFormValue(next))
}

function syncInboundDetailedForms(model: InboundEditorView, next: Inbound): void {
  model.syncSecurityFormFields(next)
  model.syncTransportFormFields(next)
  model.syncTunnelFormFieldsFromInbound(next)
  model.syncTunFormFieldsFromInbound(next)
  model.syncWireguardFormFieldsFromInbound(next)
}

function setInboundStreamChoice(model: InboundEditorView, next: Inbound, changed: StreamChoice): void {
  model.replaceEffectiveInbound(next)
  const order: readonly StreamChoice[] = changed === 'transport' ? ['transport', 'security'] : ['security', 'transport']
  for (const field of order) {
    if (field in next) {
      const value = (next as { transport?: Transport; security?: Security })[field]
      if (value) model.form.setValue(field, value.type)
    }
  }
  syncChangedInboundProtocolFields(model.form, next)
  syncInboundDetailedForms(model, next)
}

function InboundStreamChoiceControl({ label, value, options, onChange, field, issues }: StreamChoiceProps) {
  return (
    <FormItem className="w-full min-w-0 sm:col-span-2">
      <FormLabel>{label}</FormLabel>
      <Select value={value} onValueChange={onChange}>
        <FormControl>
          <SelectTrigger className="h-10 w-full py-2">
            <SelectValue />
          </SelectTrigger>
        </FormControl>
        <SelectContent>
          {options.map(option => <SelectItem key={option} value={option}>{option}</SelectItem>)}
        </SelectContent>
      </Select>
      <FormMessage />
      {issues && <FieldMessages issues={issues} field={field} />}
    </FormItem>
  )
}

function InboundTransportTypeField({ model }: InboundViewProps) {
  const { form, inbound, showTransportTypeSelect, streamFieldIssues, t, transportSelectOptions } = model
  if (!inbound || !showTransportTypeSelect) return null
  return (
    <FormField control={form.control} name="transport" render={({ field }) => (
      <InboundStreamChoiceControl
        label={t('coreEditor.field.transport', { defaultValue: 'Transport' })}
        value={transportSelectOptions.includes(field.value as Transport['type']) ? field.value : (transportSelectOptions[0] ?? 'tcp')}
        options={transportSelectOptions}
        field="transport"
        issues={streamFieldIssues}
        onChange={value => {
          field.onChange(value)
          const next = rebuildInboundTransport(inbound, value as Transport['type'])
          if (next) setInboundStreamChoice(model, next, 'transport')
        }}
      />
    )} />
  )
}

function StreamProtocolTransportFields({ model }: InboundViewProps) {
  const {
    dialogMode, inbound, patchInbound, patchSecurity,
    selected, setInvalidStreamInputs, showTransportTypeSelect, streamFieldIssues,
    t,
  } = model
  if (!(inbound && inbound.protocol !== 'unmanaged' && inbound.protocol !== 'wireguard' && 'transport' in inbound && 'security' in inbound)) return null
  return (
    <>
      {inbound.protocol === 'masque' && inbound.transport.type === 'masque' && (
        <MasqueSettingsFields
          key={`${dialogMode}:${selected}:masque`}
          side="server"
          settings={{ address: inbound.address, mtu: inbound.mtu, remoteDNS: inbound.remoteDNS }}
          onSettingsChange={next => patchInbound({ address: Array.isArray(next.address) ? next.address : [], mtu: next.mtu, remoteDNS: next.remoteDNS } as Partial<Inbound>)}
          transport={inbound.transport}
          onTransportChange={next => patchInbound({ transport: { ...next, type: 'masque' } } as Partial<Inbound>)}
          alpn={inbound.security.type === 'tls' ? (inbound.security as { alpn?: unknown }).alpn : undefined}
          onAlpnChange={inbound.security.type === 'tls' ? alpn => patchSecurity({ alpn }) : null}
          issues={streamFieldIssues}
          onInvalidInputsChange={setInvalidStreamInputs}
          t={t}
        />
      )}
      {inbound.transport?.type === 'xdrive' && (
        <XdriveSettingsFields
          key={`${dialogMode}:${selected}:${inbound.protocol}:xdrive`}
          value={inbound.transport}
          onChange={next => patchInbound({ transport: { ...next, type: 'xdrive' } } as Partial<Inbound>)}
          issues={streamFieldIssues}
          onInvalidInputsChange={setInvalidStreamInputs}
          t={t}
          shownElsewhere={['port', ...(inbound.protocol === 'vless' ? ['decryption', 'flow'] : []), ...(showTransportTypeSelect ? ['transport'] : [])]}
        />
      )}
    </>
  )
}

const XHTTP_SETTINGS_WITHOUT_GENERIC_CONTROL = new Set([
  'nogrpcheader', 'scminpostsintervalms', 'xmux', 'downloadsettings',
  'xpaddingobfsmode', 'xpaddingbytes', 'xpaddingkey', 'xpaddingheader', 'xpaddingplacement', 'xpaddingmethod',
  'sessionplacement', 'sessionkey', 'sessionidplacement', 'sessionidkey', 'sessionidtable', 'sessionidlength', 'extra',
])

type TransportMetadataFieldProps = InboundViewProps & { type: string; jsonKey: string }
type MetadataFieldDefinition = Parameters<typeof parseOutboundSettingValue>[0]
type TransportMetadataControlProps = TransportMetadataFieldProps & {
  definition: MetadataFieldDefinition
  value: string
  onChange: (value: string) => void
}

const INBOUND_TCP_HTTP_HEADER_DEFAULT = {
  type: 'http',
  request: { version: '1.1', method: 'GET', path: ['/'], headers: {} },
  response: { version: '1.1', status: '200', reason: 'OK', headers: {} },
}

function parseTcpHeaderFormValue(value: string): Record<string, unknown> | null {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function patchTransportMetadata(model: InboundEditorView, key: string, definition: MetadataFieldDefinition, value: string): void {
  try {
    model.patchTransport({ [key]: parseOutboundSettingValue(definition, value) })
  } catch {
    /* invalid JSON fragment — wait for valid input */
  }
}

function updateInboundTcpHeader(model: InboundEditorView, key: string, definition: MetadataFieldDefinition, value: string, enabled: boolean): void {
  const inbound = model.inbound
  if (!inbound || !('transport' in inbound) || !inbound.transport) return
  const cur: Record<string, unknown> = { ...inbound.transport, type: inbound.transport.type }
  if (enabled) {
    try {
      cur[key] = parseOutboundSettingValue(definition, value)
    } catch (error) {
      console.error('Failed to parse HTTP obfuscation value:', error)
      return
    }
  } else {
    delete cur[key]
  }
  model.patchInbound({ transport: cur as Transport } as Partial<Inbound>)
}

type TcpHeaderFieldsProps = Omit<TransportMetadataControlProps, 'type'>

function InboundTcpHeaderFields({ model, jsonKey, definition, value, onChange }: TcpHeaderFieldsProps) {
  const enabled = isTcpHttpObfuscationEnabled(value)
  return (
    <>
      <div className="flex items-center justify-between rounded-lg border px-3 py-2">
        <FormLabel className="font-medium">{model.t('coreEditor.inbound.tcp.httpObfuscation', { defaultValue: 'HTTP Obfuscation' })}</FormLabel>
        <FormControl>
          <Switch checked={enabled} onCheckedChange={checked => {
            const next = checked ? JSON.stringify(INBOUND_TCP_HTTP_HEADER_DEFAULT, null, 2) : ''
            onChange(next)
            updateInboundTcpHeader(model, jsonKey, definition, next, checked)
          }} />
        </FormControl>
      </div>
      {enabled && (
        <FormControl className="sm:col-span-2">
          <TcpHeaderObfuscationForm currentValue={parseTcpHeaderFormValue(value)} onValueChange={next => {
            const stringified = stringifyJsonFormRecord(next as Record<string, unknown>)
            onChange(stringified)
            patchTransportMetadata(model, jsonKey, definition, stringified)
          }} />
        </FormControl>
      )}
    </>
  )
}

function InboundTransportMetadataControl({ model, definition, type, jsonKey, value, onChange }: TransportMetadataControlProps) {
  const isBoolean = isBooleanParityField(definition)
  const raw = isJsonRawMessageField(definition)
  const wide = inferParityFieldMode(definition) !== 'scalar' || isBoolean || normalizeTransportMetaKey(jsonKey) === 'heartbeatperiod'
  return (
    <FormItem className={cn('w-full min-w-0', wide && 'sm:col-span-2')}>
      {!isBoolean && !raw && <FormLabel className="text-xs font-medium">{transportParityFieldLabel(definition, model.t)}</FormLabel>}
      {raw && type === 'tcp' ? (
        <InboundTcpHeaderFields model={model} jsonKey={jsonKey} definition={definition} value={value} onChange={onChange} />
      ) : (
        <>
          <XrayParityFormControl
            field={definition}
            value={value ?? ''}
            placeholder={inboundTransportParityPlaceholder(jsonKey)}
            renderBooleanAsToggleRow={isBoolean}
            onChange={next => {
              onChange(next)
              patchTransportMetadata(model, jsonKey, definition, next)
            }}
          />
          <FormMessage />
        </>
      )}
    </FormItem>
  )
}

function InboundTransportMetadataField({ model, type, jsonKey }: TransportMetadataFieldProps) {
  const definition = model.caps.transportSettingsFieldDefinitions[type]?.[jsonKey]
  if (!definition) return null
  // XHTTP controls above own these values; don't render a second editor for them.
  if (type === 'xhttp' && XHTTP_SETTINGS_WITHOUT_GENERIC_CONTROL.has(normalizeTransportMetaKey(jsonKey))) return null
  return (
    <FormField control={model.form.control} name={transportFieldName(jsonKey)} render={({ field }) => (
      <InboundTransportMetadataControl model={model} type={type} jsonKey={jsonKey} definition={definition}
        value={field.value} onChange={field.onChange} />
    )} />
  )
}

function InboundStreamTransportSettings({ model }: InboundViewProps) {
  const { inbound, inboundTransportType, showTransportSettings, t, transportSettingsFieldOrder } = model
  if (!(inbound && inbound.protocol !== 'unmanaged' && inbound.protocol !== 'wireguard' && 'transport' in inbound && 'security' in inbound)) return null
  return (
    <>{showTransportSettings && inboundTransportType && transportSettingsFieldOrder.length > 0 && (
      <>
        <Separator className="my-2 sm:col-span-2" />
        <div className="sm:col-span-2">
          <h4 className="text-muted-foreground mb-3 text-xs font-semibold tracking-wide uppercase">
            {t('coreEditor.inbound.transportAdvanced.title', { defaultValue: 'Transport settings' })}
          </h4>
          <div className="grid gap-3 sm:grid-cols-2">
            {inboundTransportType === 'xhttp' && <XhttpInboundSettings model={model} />}
            {transportSettingsFieldOrder.map(jsonKey => (
              <InboundTransportMetadataField key={jsonKey} model={model} type={inboundTransportType} jsonKey={jsonKey} />
            ))}
          </div>
        </div>
      </>
    )}</>
  )
}

function InboundSecurityHeading({ model }: InboundViewProps) {
  const {
    showTransportSection, t,
  } = model
  return (
    <>
      {showTransportSection ? <Separator className="my-2 sm:col-span-2" /> : null}
      <div className="mb-1 flex items-center gap-2 sm:col-span-2">
        <Shield className="text-muted-foreground h-3.5 w-3.5 shrink-0" aria-hidden />
        <h3 className="text-sm font-semibold">{t('coreEditor.inbound.securitySection', { defaultValue: 'Security' })}</h3>
      </div>
    </>
  )
}

function InboundSecurityTypeField({ model }: InboundViewProps) {
  const { form, inbound, securitySelectOptions, t } = model
  if (!inbound) return null
  return (
    <FormField control={form.control} name="security" render={({ field }) => (
      <InboundStreamChoiceControl
        label={t('coreEditor.field.securityType', { defaultValue: 'Security type' })}
        value={field.value}
        options={securitySelectOptions}
        field="security"
        onChange={value => {
          field.onChange(value)
          const next = rebuildInboundSecurity(inbound, value as EditableInboundSecurity)
          if (next) setInboundStreamChoice(model, next, 'security')
        }}
      />
    )} />
  )
}

function VlessInboundFlowControl({ model, field }: InboundViewProps & { field: ControllerRenderProps<InboundDialogFormValues, 'vlessFlow'> }) {
  const { patchInbound, streamFieldIssues, t, transportForVlessInboundFlow, vlessInboundFlowsOk } = model
  const flow = field.value ?? ''
  // No flow on xdrive; a stored one stays visible next to its error until Default is picked.
  const flowOptions = vlessFlowSelectValues(transportForVlessInboundFlow, flow, vlessInboundFlowsOk ? VLESS_INBOUND_FLOW_VALUES : [])
  return (
    <FormItem className="sm:col-span-2">
      <FormLabel className="text-muted-foreground text-xs font-semibold tracking-wide">{t('coreEditor.field.flow', { defaultValue: 'Flow' })}</FormLabel>
      <Select
        dir="ltr"
        value={flowOptions.includes(flow) ? flow : '__none'}
        onValueChange={v => {
          const next = v === '__none' ? '' : v
          field.onChange(next)
          if (next.trim() === '') patchInbound({ flow: '' } as Partial<Inbound>)
          else patchInbound({ flow: next } as Partial<Inbound>)
        }}
      >
        <FormControl>
          <SelectTrigger className="h-10 w-full min-w-0 py-2">
            <SelectValue />
          </SelectTrigger>
        </FormControl>
        <SelectContent>
          <SelectItem value="__none">{t('coreEditor.inbound.vlessFlowDefault', { defaultValue: 'Default (standard TLS proxy)' })}</SelectItem>
          {flowOptions.map(f => (
            <SelectItem key={f} value={f}>
              {f}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {vlessVisionFlowHintShown(transportForVlessInboundFlow, vlessInboundFlowsOk) ? (
        <p className="text-muted-foreground text-xs">
          {t('coreEditor.inbound.vlessFlowVisionRequiresTls', {
            defaultValue: 'XTLS Vision requires TCP with TLS/REALITY, xHTTP with TLS, or VLESS Encryption.',
          })}
        </p>
      ) : null}
      <FormMessage />
      <FieldMessages issues={streamFieldIssues} field="flow" />
    </FormItem>
  )
}

function VlessInboundFlowField({ model }: InboundViewProps) {
  const { form, inbound } = model
  if (!(inbound && inbound.protocol !== 'unmanaged' && inbound.protocol !== 'wireguard' && 'transport' in inbound && 'security' in inbound)) return null
  return (
    <>{inbound.protocol === 'vless' && (
      <FormField
        control={form.control}
        name="vlessFlow"
        render={({ field }) => (
          <VlessInboundFlowControl model={model} field={field} />
        )}
      />
    )}</>
  )
}

function InboundTlsResourceCatalog({ model }: InboundViewProps) {
  const { t, tlsCatalog } = model
  return (
    <div className="space-y-2 rounded-md border p-3">
    <h5 className="text-sm font-medium">{t('coreEditor.tlsResources.title')}</h5>
    <p className="text-xs text-muted-foreground">{t('coreEditor.tlsResources.xrayHint')}</p>
    {tlsCatalog.loading && <p role="status" className="text-xs text-muted-foreground">{t('coreEditor.tlsResources.loading')}</p>}
    {tlsCatalog.error && <p role="alert" className="text-xs text-destructive">{t('coreEditor.tlsResources.failed')}</p>}
    {!tlsCatalog.loading && !tlsCatalog.error && tlsCatalog.resources.length === 0 &&
      <p role="status" className="text-xs text-muted-foreground">{t('coreEditor.tlsResources.empty')}</p>}
    {tlsCatalog.resources.length > 0 && <CoreTlsResourceList resources={tlsCatalog.resources} />}
    <Link to="/tls-presets?tab=bindings" className="text-xs text-primary hover:underline">
      {t('coreEditor.tlsResources.manageXray')}
    </Link>
  </div>
  )
}

const EMPTY_INBOUND_TLS_CERTIFICATE: TlsCertificateUiItem = {
  mode: 'path', certificateFile: '', keyFile: '', certificate: '', key: '', ocspStapling: '', serveOnNode: false,
}

type CertificateValueInputProps = {
  label: string
  placeholder: string
  value: string
  onCommit: (value: string) => void
  content?: boolean
}

function CertificateValueInput({ label, placeholder, value, onCommit, content }: CertificateValueInputProps) {
  const update = (next: string) => { if (next !== value) onCommit(next) }
  return (
    <div className="space-y-1">
      <FormLabel className="text-muted-foreground text-[11px] font-medium">{label}</FormLabel>
      {content ? (
        <Textarea dir="ltr" rows={5} className="text-xs" placeholder={placeholder} defaultValue={value} onBlur={event => update(event.target.value)} />
      ) : (
        <Input dir="ltr" className="text-xs" placeholder={placeholder} defaultValue={value} onBlur={event => update(event.target.value)} />
      )}
    </div>
  )
}

type InboundTlsCertificateRowProps = InboundViewProps & { cert: TlsCertificateUiItem; index: number }

function InboundTlsCertificateTextFields({ model, cert, index }: InboundTlsCertificateRowProps) {
  const { t } = model
  const patch = (field: keyof TlsCertificateUiItem) => (value: string) => updateInboundTlsCertificate(model, index, { [field]: value })
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {cert.mode === 'path' ? (
        <>
          <CertificateValueInput
            label={t('coreEditor.inbound.tlsCertificates.certificateFile', { defaultValue: 'Certificate file' })}
            placeholder="/path/fullchain.pem" value={cert.certificateFile} onCommit={patch('certificateFile')}
          />
          <CertificateValueInput
            label={t('coreEditor.inbound.tlsCertificates.keyFile', { defaultValue: 'Key file' })}
            placeholder="/path/key.pem" value={cert.keyFile} onCommit={patch('keyFile')}
          />
        </>
      ) : (
        <>
          <CertificateValueInput content
            label={t('coreEditor.inbound.tlsCertificates.certificateContent', { defaultValue: 'Certificate content' })}
            placeholder="-----BEGIN CERTIFICATE-----" value={cert.certificate} onCommit={patch('certificate')}
          />
          <CertificateValueInput content
            label={t('coreEditor.inbound.tlsCertificates.keyContent', { defaultValue: 'Key content' })}
            placeholder="-----BEGIN PRIVATE KEY-----" value={cert.key} onCommit={patch('key')}
          />
        </>
      )}
      <div className="space-y-1 sm:col-span-2">
        <FormLabel className="text-muted-foreground text-[11px] font-medium">
          {t('coreEditor.inbound.tlsCertificates.ocspStapling', { defaultValue: 'OCSP stapling' })}
        </FormLabel>
        <Input dir="ltr" className="h-9 w-full text-xs" type="number" inputMode="numeric" placeholder="3600"
          defaultValue={cert.ocspStapling} onBlur={event => {
            if (event.target.value !== cert.ocspStapling) patch('ocspStapling')(event.target.value)
          }}
        />
      </div>
    </div>
  )
}

function updateInboundTlsCertificate(model: InboundEditorView, index: number, patch: Partial<TlsCertificateUiItem>): void {
  const next = [...model.tlsCertificates]
  next[index] = { ...next[index], ...patch }
  model.setTlsCertificates(next)
}

function InboundTlsCertificateRow({ model, cert, index }: InboundTlsCertificateRowProps) {
  const { t, tlsCertificates, setTlsCertificates } = model
  const checkboxId = `inbound-tls-cert-serve-on-node-${index}`
  return (
    <div className="space-y-2 rounded-md border p-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-xs font-medium">
          {t('coreEditor.inbound.tlsCertificates.certIndex', { index: index + 1, defaultValue: `Certificate #${index + 1}` })}
        </span>
        <Button type="button" variant="ghost" size="icon"
          className="size-9 shrink-0 border-red-500/20 transition-colors hover:border-red-500 hover:bg-red-50 dark:hover:bg-red-950/20"
          onClick={() => setTlsCertificates(tlsCertificates.filter((_, current) => current !== index))}
        >
          <Trash2 className="text-red-500" />
        </Button>
      </div>
      <Tabs value={cert.mode} onValueChange={value => {
        const mode = value === 'content' ? 'content' : 'path'
        if (mode !== cert.mode) updateInboundTlsCertificate(model, index, { mode })
      }}>
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="path">{t('coreEditor.inbound.tlsCertificates.filePathTab', { defaultValue: 'File path' })}</TabsTrigger>
          <TabsTrigger value="content">{t('coreEditor.inbound.tlsCertificates.fileContentTab', { defaultValue: 'File content' })}</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="flex items-start gap-2 rounded-md border border-dashed px-2 py-2">
        <Checkbox id={checkboxId} checked={cert.serveOnNode}
          onCheckedChange={checked => updateInboundTlsCertificate(model, index, { serveOnNode: checked === true })}
        />
        <div className="grid gap-0.5 leading-tight">
          <label htmlFor={checkboxId} className="cursor-pointer text-xs font-medium">
            {t('coreEditor.inbound.tlsCertificateServeOnNode', { defaultValue: 'Serve on node' })}
          </label>
          <p className="text-muted-foreground text-[11px]">
            {t('coreEditor.inbound.tlsCertificateServeOnNodeHint', {
              defaultValue: 'Certificate files are only used on the node; the server will not read them for SNI.',
            })}
          </p>
        </div>
      </div>
      <InboundTlsCertificateTextFields model={model} cert={cert} index={index} />
    </div>
  )
}

function InboundTlsCertificateSettings({ model }: InboundViewProps) {
  const { t, setTlsCertificates, tlsCertificates } = model
  return (
    <div className="space-y-2 sm:col-span-2">
      <InboundTlsResourceCatalog model={model} />
      <div className="flex items-center justify-between">
        <FormLabel className="text-xs font-medium">{t('coreEditor.inbound.tlsCertificates.sectionLabel', { defaultValue: 'Certificates' })}</FormLabel>
        <Button type="button" variant="outline" size="icon" className="size-7"
          onClick={() => setTlsCertificates([...tlsCertificates, { ...EMPTY_INBOUND_TLS_CERTIFICATE }])}
        >
          <Plus className="size-4" />
        </Button>
      </div>
      {tlsCertificates.length === 0 ? (
        <div className="text-muted-foreground rounded-md border border-dashed px-3 py-2 text-xs">
          {t('coreEditor.inbound.tlsCertificates.emptyHint', { defaultValue: 'No certificates yet. Click + to add one.' })}
        </div>
      ) : (
        <div className="space-y-2">
          {tlsCertificates.map((cert, index) => <InboundTlsCertificateRow key={`tls-cert-${index}`} model={model} cert={cert} index={index} />)}
        </div>
      )}
    </div>
  )
}

type EchForceQueryControlProps = InboundViewProps & { value: string; onChange: (value: string) => void }

function EchForceQueryControl({ model, value, onChange }: EchForceQueryControlProps) {
  const { applyTlsEchPatch, t } = model
  return (
    <FormItem className="w-full min-w-0">
      <FormLabel className="text-muted-foreground text-xs font-medium">{t('coreEditor.inbound.ech.forceQuery', { defaultValue: 'ECH force query' })}</FormLabel>
      <Select value={value && String(value).trim() !== '' ? value : '__default'} onValueChange={choice => {
        const next = choice === '__default' ? '' : choice
        onChange(next)
        applyTlsEchPatch({ echForceQuery: next })
      }}>
        <FormControl>
          <SelectTrigger className="h-10 w-full min-w-0"><SelectValue /></SelectTrigger>
        </FormControl>
        <SelectContent>
          <SelectItem value="__default">{t('coreEditor.inbound.ech.forceQueryDefault', { defaultValue: 'Default' })}</SelectItem>
          <SelectItem value="none">none</SelectItem>
          <SelectItem value="half">half</SelectItem>
          <SelectItem value="full">full</SelectItem>
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

type EchTextFieldProps = InboundViewProps & {
  name: 'echServerKeys' | 'echConfigList'
  label: string
  placeholder: string
}

function EchTextControl({ model, name, label, placeholder, value, onChange }: EchTextFieldProps & {
  value: string; onChange: (value: string) => void
}) {
  return (
    <FormItem className="w-full min-w-0 sm:col-span-2">
      <FormLabel className="text-muted-foreground text-xs font-medium">{label}</FormLabel>
      <FormControl>
        <Textarea dir="ltr" rows={3} className="min-h-[72px] w-full min-w-0 resize-y text-xs"
          placeholder={placeholder} defaultValue={value ?? ''} onBlur={event => {
            const next = event.target.value
            onChange(next)
            model.applyTlsEchPatch({ [name]: next })
          }}
        />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function EchTextField(props: EchTextFieldProps) {
  return <FormField control={props.model.form.control} name={securityFieldName(props.name)} render={({ field }) => (
    <EchTextControl {...props} value={field.value} onChange={field.onChange} />
  )} />
}

function EchUsageOption({ model }: InboundViewProps) {
  const { echUsageOption, setEchUsageOption, t } = model
  return (
    <FormItem className="w-full min-w-0">
      <FormLabel className="text-muted-foreground text-xs font-medium">{t('coreEditor.inbound.ech.usageOption', { defaultValue: 'Usage option' })}</FormLabel>
      <Select value={echUsageOption} onValueChange={value => setEchUsageOption(value as typeof echUsageOption)}>
        <FormControl>
          <SelectTrigger className="h-10 w-full min-w-0"><SelectValue /></SelectTrigger>
        </FormControl>
        <SelectContent>
          <SelectItem value="default">{t('coreEditor.inbound.ech.usageDefault', { defaultValue: 'Default' })}</SelectItem>
          <SelectItem value="preferred">{t('coreEditor.inbound.ech.usagePreferred', { defaultValue: 'Preferred' })}</SelectItem>
          <SelectItem value="required">{t('coreEditor.inbound.ech.usageRequired', { defaultValue: 'Required' })}</SelectItem>
        </SelectContent>
      </Select>
    </FormItem>
  )
}

function InboundTlsEchSettings({ model }: InboundViewProps) {
  const { form, handleGenerateEchCertificate, t } = model
  return (
    <Accordion type="single" collapsible className="w-full min-w-0 sm:col-span-2">
      <AccordionItem value="ech" className={INBOUND_SECURITY_SUBACCORDION_ITEM_CLASS}>
        <AccordionTrigger>
          <div className="flex min-w-0 items-center gap-2">
            <KeyRound className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
            <span className="truncate text-left">{t('coreEditor.inbound.ech.sectionTitle', { defaultValue: 'ECH (Encrypted Client Hello)' })}</span>
          </div>
        </AccordionTrigger>
        <AccordionContent className="space-y-4 px-2 pb-4">
          <p className="text-muted-foreground text-xs leading-relaxed">
            {t('coreEditor.inbound.ech.sectionHint', {
              defaultValue: 'Configure ECH server keys, config list, and force-query behavior. Generate fills key material according to the usage option.',
            })}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <EchUsageOption model={model} />
            <FormField control={form.control} name={securityFieldName('echForceQuery')} render={({ field }) => (
              <EchForceQueryControl model={model} value={field.value} onChange={field.onChange} />
            )} />
            <EchTextField model={model} name="echServerKeys"
              label={t('coreEditor.inbound.ech.echKey', { defaultValue: 'ECH key' })}
              placeholder="ECH server keys (PEM or base64 per Xray TLS ECH docs)"
            />
            <EchTextField model={model} name="echConfigList"
              label={t('coreEditor.inbound.ech.echConfig', { defaultValue: 'ECH config' })}
              placeholder="ECH ECHConfigList (base64 per Xray docs)"
            />
          </div>
          <LoaderButton type="button" onClick={handleGenerateEchCertificate}
            className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11" isLoading={false}
          >
            <span className="flex items-center gap-2 truncate">{t('coreEditor.inbound.ech.generateCert', { defaultValue: 'Generate ECH certificate' })}</span>
          </LoaderButton>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  )
}

function InboundRealityPresetMode({ model }: InboundViewProps) {
  const { coreId, detailOpen, dialogMode, finalizeDetailClose, form, hasActualChanges, inbound, realityPresetId, watchedRealityKeyMode } = model
  if (!inbound || inbound.protocol === 'unmanaged' || inbound.protocol === 'wireguard' || !('transport' in inbound) || !('security' in inbound)) return null
  return (
    <RealityPresetModeSelector
      open={detailOpen}
      coreId={coreId}
      inboundSaved={dialogMode === 'edit'}
      inboundTag={inbound.tag}
      initialPresetId={realityPresetId}
      hasUnsavedChanges={hasActualChanges}
      mode={watchedRealityKeyMode}
      onModeChange={mode => {
        form.setValue('realityKeyMode', mode)
        form.clearErrors(['sec_privateKey', 'sec_mldsa65Seed', 'sec_mldsa65Verify'])
      }}
      onApplied={() => finalizeDetailClose()}
    />
  )
}

function InboundRealityActions({ model, jsonKey }: InboundViewProps & { jsonKey: string }) {
  const {
    form, generateRealityKeys, generateShortId, handleGenerateMldsa65, isGeneratingMldsa65, isGeneratingRealityKeyPair,
    isGeneratingRealityShortId, realityPresetId, setIsRealityScanOpen, setRealityScanTarget, t, watchedRealityKeyMode,
  } = model
  const allowsManualKeyActions = watchedRealityKeyMode === 'manual' && !realityPresetId
  return (
    <>
      {allowsManualKeyActions && jsonKey === 'serverNames' && (
      <div className="sm:col-span-2">
        <LoaderButton
          type="button"
          onClick={() => void generateRealityKeys()}
          className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11"
          isLoading={isGeneratingRealityKeyPair}
          loadingText={t('coreConfigModal.generatingKeyPair')}
        >
          <span className="flex items-center gap-2 truncate">{t('coreConfigModal.generateKeyPair')}</span>
        </LoaderButton>
      </div>
    )}
    {allowsManualKeyActions && jsonKey === 'publicKey' && (
      <div className="sm:col-span-2">
        <LoaderButton
          type="button"
          onClick={() => void generateShortId()}
          className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11"
          isLoading={isGeneratingRealityShortId}
          loadingText={t('coreConfigModal.generatingShortId')}
        >
          <span className="flex items-center gap-2 truncate">{t('coreConfigModal.generateShortId')}</span>
        </LoaderButton>
      </div>
    )}
    {allowsManualKeyActions && jsonKey === 'fingerprint' && (
      <div className="w-full min-w-0 space-y-2 sm:col-span-2">
        <LoaderButton
          type="button"
          onClick={() => void handleGenerateMldsa65()}
          className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11"
          isLoading={isGeneratingMldsa65}
          loadingText={t('coreConfigModal.generatingMldsa65')}
        >
          <span className="flex items-center gap-2 truncate">{t('coreConfigModal.generateMldsa65')}</span>
        </LoaderButton>
        <p className="text-muted-foreground text-xs leading-relaxed">
          {t('coreConfigModal.mldsa65DestCertHint', {
            defaultValue:
              'Optional. Requires a matching seed+verify pair. The REALITY target should use a large (typically RSA) certificate — ECDSA targets often fail silently with no useful client/server logs.',
          })}
        </p>
      </div>
    )}
    {jsonKey === 'target' && (
      <div className={INBOUND_SECURITY_ACTION_GRID_ITEM_CLASS}>
        <LoaderButton
          type="button"
          variant="outline"
          onClick={() => {
            const destValue = form.getValues(securityFieldName('target'))
            setRealityScanTarget(typeof destValue === 'string' ? destValue : '')
            setIsRealityScanOpen(true)
          }}
          className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11"
          isLoading={false}
        >
          <span className="flex items-center gap-2 truncate">{t('coreConfigModal.scanRealityTarget', { defaultValue: 'Scan target' })}</span>
        </LoaderButton>
      </div>
    )}
    </>
  )
}

const REALITY_PRESET_FIELDS = new Set(['privateKey', 'publicKey', 'shortIds', 'shortId', 'mldsa65Seed', 'mldsa65Verify'])
const HYSTERIA_OWNED_TLS_FIELDS = new Set(['minVersion', 'maxVersion'])
const ECH_OWNED_TLS_FIELDS = new Set(['echServerKeys', 'echConfigList', 'echForceQuery'])

type SecurityMetadataFieldProps = InboundViewProps & { type: string; jsonKey: string }
type SecurityMetadataControlProps = SecurityMetadataFieldProps & {
  definition: MetadataFieldDefinition
  value: string
  onChange: (value: string) => void
}

function showInboundGenericSecurityField({ model, type, jsonKey }: SecurityMetadataFieldProps): boolean {
  const managedReality = type === 'reality' && (model.watchedRealityKeyMode === 'preset' || Boolean(model.realityPresetId))
  if (managedReality && REALITY_PRESET_FIELDS.has(jsonKey)) return false
  if (model.inbound?.protocol === 'masque' && jsonKey === 'alpn') return false
  if (type !== 'tls') return true
  if (model.inbound?.protocol === 'hysteria' && HYSTERIA_OWNED_TLS_FIELDS.has(jsonKey)) return false
  return !ECH_OWNED_TLS_FIELDS.has(jsonKey)
}

function patchSecurityMetadata(model: InboundEditorView, field: string, definition: MetadataFieldDefinition, value: string): void {
  try {
    model.patchSecurity({ [field]: parseOutboundSettingValue(definition, value) })
  } catch {
    /* invalid JSON fragment — wait for valid input */
  }
  model.revalidateRealityInboundForm()
}

function InboundSecurityMetadataControl({ model, type, jsonKey, definition, value, onChange }: SecurityMetadataControlProps) {
  const isBoolean = isBooleanParityField(definition)
  const wide = inferParityFieldMode(definition) !== 'scalar' || isBoolean ||
    ['xver', 'serverName', 'serverNames'].includes(jsonKey) || (type === 'reality' && jsonKey === 'fingerprint')
  return (
    <FormItem className={cn('w-full min-w-0', wide && 'sm:col-span-2')}>
      {!isBoolean && <FormLabel className="text-xs font-medium">{transportParityFieldLabel(definition, model.t)}</FormLabel>}
      <XrayParityFormControl
        field={definition} value={value ?? ''} placeholder={inboundSecurityParityPlaceholder(jsonKey)}
        renderBooleanAsToggleRow={isBoolean} disabled={type === 'reality' && jsonKey === 'publicKey'}
        onChange={next => {
          onChange(next)
          patchSecurityMetadata(model, jsonKey, definition, next)
        }}
      />
      <FormMessage />
    </FormItem>
  )
}

function InboundSecurityMetadataField(props: SecurityMetadataFieldProps) {
  const { model, type, jsonKey } = props
  if (!showInboundGenericSecurityField(props)) return null
  const definition = getInboundSecurityFieldDefinition(model.caps, type, jsonKey)
  if (!definition) return null
  return (
    <>
      {jsonKey !== 'echSockopt' && (
        <FormField control={model.form.control} name={securityFieldName(jsonKey)} render={({ field }) => (
          <InboundSecurityMetadataControl {...props} definition={definition} value={field.value} onChange={field.onChange} />
        )} />
      )}
      {type === 'tls' && jsonKey === 'echSockopt' && <InboundTlsEchSettings model={model} />}
      {type === 'reality' && <InboundRealityActions model={model} jsonKey={jsonKey} />}
    </>
  )
}

function InboundStreamSecuritySettings({ model }: InboundViewProps) {
  const { displaySecurityFieldOrderMain, inbound, inboundSecurityType, securityFieldOrder, t } = model
  if (!inbound || !inboundSecurityType || securityFieldOrder.length === 0) return null
  return (
    <>
      <Separator className="my-2 sm:col-span-2" />
      <div className="sm:col-span-2">
        <h4 className="text-muted-foreground mb-3 text-xs font-semibold tracking-wide uppercase">
          {t('coreEditor.inbound.securityAdvanced.title', { defaultValue: 'Security settings' })}
        </h4>
        <div className="grid gap-3 sm:grid-cols-2">
          {inboundSecurityType === 'tls' && <InboundTlsCertificateSettings model={model} />}
          {inboundSecurityType === 'reality' && <InboundRealityPresetMode model={model} />}
          {displaySecurityFieldOrderMain.map(jsonKey => (
            <InboundSecurityMetadataField key={jsonKey} model={model} type={inboundSecurityType} jsonKey={jsonKey} />
          ))}
        </div>
      </div>
    </>
  )
}

function StreamInboundFallbacks({ model }: InboundViewProps) {
  const {
    inbound, inboundFallbacks, patchInbound, showFallbacksEditor,
  } = model
  if (!(inbound && inbound.protocol !== 'unmanaged' && inbound.protocol !== 'wireguard' && 'transport' in inbound && 'security' in inbound)) return null
  return (
    <>{showFallbacksEditor && inbound ? (
      <div className="sm:col-span-2">
        <InboundFallbacksEditor fallbacks={inboundFallbacks} onPersist={fb => patchInbound({ fallbacks: fb } as Partial<Inbound>)} />
      </div>
    ) : null}</>
  )
}

type InboundTlsFlagControlProps = InboundViewProps & {
  definition: MetadataFieldDefinition
  jsonKey: string
  value: string
  onChange: (value: string) => void
}

function InboundTlsFlagControl({ model, definition, jsonKey, value, onChange }: InboundTlsFlagControlProps) {
  return (
    <FormItem className="w-full min-w-0">
      <XrayParityFormControl field={definition} value={value ?? ''} renderBooleanAsToggleRow onChange={next => {
        onChange(next)
        try {
          model.patchSecurity({ [jsonKey]: parseOutboundSettingValue(definition, next) })
        } catch {
          /* invalid JSON fragment — wait for valid input */
        }
      }} />
      <FormMessage />
    </FormItem>
  )
}

function InboundTlsFlagField({ model, jsonKey }: InboundViewProps & { jsonKey: string }) {
  const definition = model.caps.securityFieldDefinitions.tls?.[jsonKey]
  if (!definition) return null
  return <FormField control={model.form.control} name={securityFieldName(jsonKey)} render={({ field }) => (
    <InboundTlsFlagControl model={model} jsonKey={jsonKey} definition={definition} value={field.value} onChange={field.onChange} />
  )} />
}

function InboundTlsFlags({ model }: InboundViewProps) {
  const { inboundSecurityType, inboundTlsBooleanGridFieldOrder } = model
  if (inboundSecurityType !== 'tls' || inboundTlsBooleanGridFieldOrder.length === 0) return null
  return (
    <div className="sm:col-span-2">
      <div className="grid gap-3 sm:grid-cols-2">
        {inboundTlsBooleanGridFieldOrder.map(jsonKey => <InboundTlsFlagField key={jsonKey} model={model} jsonKey={jsonKey} />)}
      </div>
    </div>
  )
}

function StreamInboundFields({ model }: InboundViewProps) {
  const {
    form, inbound, renderInboundFinalmask, renderInboundSockopt, sniffingFields,
    t, patchHysteriaServerSettings, hysteriaMasqueradeType,
  } = model
  const hysteriaSettings = { form, t, patchHysteriaServerSettings, hysteriaMasqueradeType, generatePassword }
  return (
    inbound && inbound.protocol !== 'unmanaged' && inbound.protocol !== 'wireguard' && 'transport' in inbound && 'security' in inbound && (
      <Form {...form}>
        <form className="flex flex-col gap-4 pb-6" onSubmit={e => e.preventDefault()}>
          <div className="grid gap-4 sm:grid-cols-2">
            <InboundTagField model={model} />

            <InboundProtocolField model={model} />

            <InboundListenField model={model} />

            <StreamInboundPortField model={model} />

            <VlessInboundEncryptionFields model={model} />

            <ShadowsocksInboundSettings model={model} />

            <InboundTransportHeading model={model} />

            <InboundTransportTypeField model={model} />

            <StreamProtocolTransportFields model={model} />

            {inbound.protocol === 'hysteria' && <HysteriaInboundSettings model={hysteriaSettings} />}

            <InboundStreamTransportSettings model={model} />

            <InboundSecurityHeading model={model} />

            <InboundSecurityTypeField model={model} />

            <VlessInboundFlowField model={model} />

            <InboundStreamSecuritySettings model={model} />
            <StreamInboundFallbacks model={model} />
            <InboundTlsFlags model={model} />
            {renderInboundSockopt()}
            {renderInboundFinalmask()}
            {inbound.protocol !== 'hysteria' ? sniffingFields : null}
          </div>
        </form>
      </Form>
    )
  )
}

function TunnelInboundPortField({ model }: InboundViewProps) {
  return <InboundPortField model={model} mode="tunnel" />
}

function TunnelInboundRewriteFields({ model }: InboundViewProps) {
  const {
    form, patchTunnelInboundFields, t,
  } = model
  return (
    <div className="grid gap-3 sm:col-span-2 sm:grid-cols-2 sm:gap-4">
      <FormField
        control={form.control}
        name="tunnelRewriteAddress"
        render={({ field }) => (
          <FormItem className="min-w-0">
            <FormLabel>{t('coreEditor.inbound.tunnel.targetAddress', { defaultValue: 'Target address' })}</FormLabel>
            <FormControl>
              <Input
                {...field}
                autoComplete="off"
                dir="ltr"
                className="h-10"
                placeholder="8.8.8.8"
                onChange={e => {
                  const v = e.target.value
                  field.onChange(v)
                  patchTunnelInboundFields({ rewriteAddress: v })
                }}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name="tunnelRewritePort"
        render={({ field }) => (
          <FormItem className="min-w-0">
            <FormLabel>{t('coreEditor.inbound.tunnel.destinationPort', { defaultValue: 'Destination port' })}</FormLabel>
            <FormControl>
              <Input
                {...field}
                autoComplete="off"
                dir="ltr"
                className="h-10"
                placeholder="53"
                onChange={e => {
                  const v = e.target.value
                  field.onChange(v)
                  patchTunnelInboundFields({ rewritePort: v })
                }}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  )
}

type TunnelPortMapRow = { listenPort: string; target: string }
type TunnelMappingRowProps = InboundViewProps & {
  row: TunnelPortMapRow
  number: number
  removeLabel: string
  onChange: (patch: Partial<TunnelPortMapRow>) => void
  onRemove: () => void
  onTargetBlur?: () => void
}

function TunnelMappingRow({ model, row, number, removeLabel, onChange, onRemove, onTargetBlur }: TunnelMappingRowProps) {
  const { t } = model
  const local = t('coreEditor.inbound.tunnel.mapColLocalPort', { defaultValue: 'Local port' })
  const remote = t('coreEditor.inbound.tunnel.mapColRemote', { defaultValue: 'Remote target' })
  return (
    <li className="p-3 sm:p-2.5">
      <div className={cn('grid gap-3', TUNNEL_PORT_MAP_ROW_GRID)}>
        <span className="text-muted-foreground w-6 shrink-0 pt-2 text-center text-xs tabular-nums">
          <span className="sm:hidden">{t('coreEditor.inbound.tunnel.mapRowLabel', { defaultValue: 'Mapping' })} </span>
          {number}
        </span>
        <div className="min-w-0 space-y-1">
          <span className="text-muted-foreground text-xs sm:hidden">{local}</span>
          <Input dir="ltr" className="h-9 text-xs" inputMode="numeric" aria-label={local} value={row.listenPort}
            placeholder={t('coreEditor.inbound.tunnel.mapPortPlaceholder', { defaultValue: 'e.g. 5555' })}
            onChange={event => onChange({ listenPort: event.target.value })}
          />
        </div>
        <div className="min-w-0 space-y-1">
          <span className="text-muted-foreground text-xs sm:hidden">{remote}</span>
          <Input dir="ltr" className="h-9 text-xs" aria-label={remote} value={row.target}
            placeholder={t('coreEditor.inbound.tunnel.mapTargetPlaceholder', { defaultValue: 'e.g. 1.1.1.1:443' })}
            onChange={event => onChange({ target: event.target.value })} onBlur={onTargetBlur}
          />
        </div>
        <div className="flex justify-end pt-1 sm:justify-start sm:pt-0">
          <Button type="button" variant="ghost" size="icon" className="size-9 shrink-0"
            title={removeLabel} aria-label={removeLabel} onClick={onRemove}>
            <Trash2 className="size-4" />
          </Button>
        </div>
      </div>
    </li>
  )
}

function updateTunnelCommittedMapping(model: InboundEditorView, index: number, patch: Partial<TunnelPortMapRow>): void {
  const next = [...model.tunnelCommittedPortMapRows]
  next[index] = { ...next[index], ...patch }
  model.persistTunnelPortMapRows(next)
}

function TunnelMappingTable({ model }: InboundViewProps) {
  const {
    commitTunnelBlankPortMapSlot, inbound, persistTunnelPortMapRows, setTunnelBlankPortMapRows,
    t, tunnelBlankPortMapRows, tunnelCommittedPortMapRows,
  } = model
  const count = tunnelCommittedPortMapRows.length
  if (!inbound || count + tunnelBlankPortMapRows.length === 0) return null
  return (
    <div className="rounded-md border">
      <div className={cn('text-muted-foreground hidden border-b px-3 py-2 text-xs font-medium', TUNNEL_PORT_MAP_ROW_GRID)}>
        <span className="text-center tabular-nums">{t('coreEditor.inbound.tunnel.mapColIndex', { defaultValue: '#' })}</span>
        <span>{t('coreEditor.inbound.tunnel.mapColLocalPort', { defaultValue: 'Local port' })}</span>
        <span className="min-w-0">{t('coreEditor.inbound.tunnel.mapColRemote', { defaultValue: 'Remote target' })}</span>
        <span className="sr-only">{t('coreEditor.inbound.tunnel.removeMappingShort', { defaultValue: 'Remove' })}</span>
      </div>
      <ul className="divide-y">
        {tunnelCommittedPortMapRows.map((row, index) => (
          <TunnelMappingRow key={`tunnel-map-c-${inbound.tag}-${index}-${row.listenPort}`}
            model={model} row={row} number={index + 1}
            removeLabel={t('coreEditor.inbound.tunnel.removeMapping', { defaultValue: 'Remove row' })}
            onChange={patch => updateTunnelCommittedMapping(model, index, patch)}
            onRemove={() => persistTunnelPortMapRows(tunnelCommittedPortMapRows.filter((_, current) => current !== index))}
          />
        ))}
        {tunnelBlankPortMapRows.map((row, index) => (
          <TunnelMappingRow key={`tunnel-map-b-${index}`} model={model} row={row} number={count + index + 1}
            removeLabel={t('coreEditor.inbound.tunnel.discardDraftRow', { defaultValue: 'Clear row' })}
            onChange={patch => setTunnelBlankPortMapRows(rows => rows.map((entry, current) => current === index ? { ...entry, ...patch } : entry))}
            onRemove={() => setTunnelBlankPortMapRows(rows => rows.length <= 1 ? [] : rows.filter((_, current) => current !== index))}
            onTargetBlur={() => commitTunnelBlankPortMapSlot(index)}
          />
        ))}
      </ul>
    </div>
  )
}

function TunnelInboundPortMapFields({ model }: InboundViewProps) {
  const { setTunnelBlankPortMapRows, t } = model
  const addLabel = t('coreEditor.inbound.tunnel.addMapping', { defaultValue: 'Add mapping' })
  return (
    <div className="space-y-3 sm:col-span-2">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
        <div className="min-w-0 space-y-1">
          <FormLabel>{t('coreEditor.inbound.tunnel.portMapping', { defaultValue: 'Port mapping' })}</FormLabel>
          <p className="text-muted-foreground text-xs leading-relaxed">{t('coreEditor.inbound.tunnel.mapHint', { defaultValue: 'Optional: host:port, :port, or host:.' })}</p>
        </div>
        <Button type="button" variant="outline" size="icon" className="size-9 shrink-0 self-start"
          title={addLabel} aria-label={addLabel}
          onClick={() => setTunnelBlankPortMapRows(rows => [...rows, { listenPort: '', target: '' }])}
        >
          <Plus className="size-4" aria-hidden />
        </Button>
      </div>
      <TunnelMappingTable model={model} />
    </div>
  )
}

function TunnelNetworkSelectControl({ model, field }: InboundViewProps & { field: ControllerRenderProps<InboundDialogFormValues, 'tunnelAllowedNetwork'> }) {
  const { patchTunnelInboundFields, t } = model
  return (
  <FormItem className="min-w-0 sm:col-span-2">
    <FormLabel>{t('coreEditor.inbound.tunnel.network', { defaultValue: 'Network' })}</FormLabel>
    <Select
      value={field.value}
      onValueChange={v => {
        field.onChange(v)
        patchTunnelInboundFields({ allowedNetwork: v })
      }}
    >
      <FormControl>
        <SelectTrigger className="h-10 w-full min-w-0">
          <SelectValue />
        </SelectTrigger>
      </FormControl>
      <SelectContent>
        <SelectItem value="tcp">TCP</SelectItem>
        <SelectItem value="udp">UDP</SelectItem>
        <SelectItem value="tcp,udp">TCP,UDP</SelectItem>
      </SelectContent>
    </Select>
    <FormMessage />
  </FormItem>
)
}

function TunnelInboundNetworkFields({ model }: InboundViewProps) {
  const { form, patchTunnelInboundFields, t } = model
  return (
    <>
      <FormField
        control={form.control}
        name="tunnelAllowedNetwork"
        render={({ field }) => (
          <TunnelNetworkSelectControl model={model} field={field} />
        )}
      />
      <FormField
        control={form.control}
        name="tunnelFollowRedirect"
        render={({ field }) => (
          <FormItem className="border-border bg-background/60 flex flex-row items-center justify-between gap-3 space-y-0 rounded-md border px-3 py-2.5 shadow-sm sm:col-span-2">
            <FormLabel className="cursor-pointer text-sm font-medium">{t('coreEditor.inbound.tunnel.followRedirect', { defaultValue: 'Follow redirect' })}</FormLabel>
            <FormControl>
              <Switch
                checked={field.value === 'true'}
                onCheckedChange={(checked: boolean) => {
                  const v = checked ? 'true' : 'false'
                  field.onChange(v)
                  patchTunnelInboundFields({ followRedirect: checked })
                }}
              />
            </FormControl>
          </FormItem>
        )}
      />
    </>
  )
}

function TunnelInboundFields({ model }: InboundViewProps) {
  const {
    form, inbound, renderInboundFinalmask, renderInboundSockopt, sniffingFields,
    t, patchHysteriaServerSettings, hysteriaMasqueradeType,
  } = model
  const hysteriaSettings = { form, t, patchHysteriaServerSettings, hysteriaMasqueradeType, generatePassword }
  return (
    inbound && inbound.protocol !== 'unmanaged' && !('transport' in inbound) && isTunnelInboundProtocol(inbound.protocol) && (
      <Form {...form}>
        <form className="space-y-4" onSubmit={e => e.preventDefault()}>
          <div className="grid gap-3 sm:grid-cols-2">
            <InboundTagField model={model} />
            <InboundProtocolField model={model} />
            <InboundListenField model={model} />
            <TunnelInboundPortField model={model} />

            <TunnelInboundRewriteFields model={model} />

            <TunnelInboundPortMapFields model={model} />

            <TunnelInboundNetworkFields model={model} />

            {renderInboundSockopt()}
            {renderInboundFinalmask()}
            {sniffingFields}
          </div>
        </form>
      </Form>
    )
  )
}

function SpecialInboundPortField({ model }: InboundViewProps) {
  if (!model.inbound || model.inbound.protocol === 'tun') return null
  return <InboundPortField model={model} mode="special" wireguard={model.inbound.protocol === 'wireguard'} />
}

type TunFormText = 'tunName' | 'tunMtu'
type TunNetworkField = 'gateway' | 'dns' | 'autoSystemRoutingTable'
type TunTextControlProps = InboundViewProps & {
  name: TunFormText
  field: ControllerRenderProps<InboundDialogFormValues, TunFormText>
  invalid: boolean
}

function patchTunText(model: InboundEditorView, name: TunFormText, raw: string): void {
  if (name === 'tunName') {
    model.patchInbound({ name: raw.trim() === '' ? undefined : raw } as Partial<Inbound>)
    return
  }
  const trimmed = raw.trim()
  const number = Number(trimmed)
  const mtu = trimmed !== '' && Number.isFinite(number) ? Math.trunc(number) : undefined
  model.patchInbound({ mtu } as Partial<Inbound>)
}

function TunTextControl({ model, name, field, invalid }: TunTextControlProps) {
  const { t } = model
  const label = name === 'tunName' ? t('coreEditor.inbound.tun.name', { defaultValue: 'Interface Name' }) : t('coreEditor.inbound.tun.mtu', { defaultValue: 'MTU' })
  return (
    <FormItem>
      <FormLabel className="text-sm">{label}</FormLabel>
      <FormControl>
        <Input {...field} dir="ltr" className="h-10" isError={invalid} inputMode={name === 'tunMtu' ? 'numeric' : undefined} onChange={event => {
          const value = event.target.value
          field.onChange(value)
          patchTunText(model, name, value)
        }} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function TunTextField({ model, name }: InboundViewProps & { name: TunFormText }) {
  return <FormField control={model.form.control} name={name} render={({ field, fieldState }) => (
    <TunTextControl model={model} name={name} field={field} invalid={!!fieldState.error} />
  )} />
}

function tunGatewayLabels(t: InboundEditorView['t']) {
  return {
    label: t('coreEditor.inbound.tun.gateway', { defaultValue: 'Gateway' }),
    placeholder: t('coreEditor.inbound.tun.gatewayHint', { defaultValue: 'One CIDR per line, e.g. 10.0.0.1/16' }),
    addPlaceholder: t('coreEditor.inbound.tun.gatewayAddPlaceholder', { defaultValue: 'Add gateway CIDR' }),
    itemsLabel: t('coreEditor.inbound.tun.gatewayItems', { defaultValue: 'Gateway CIDRs' }),
    emptyMessage: t('coreEditor.inbound.tun.noGatewayItems', { defaultValue: 'No gateway CIDR added.' }),
  }
}

function tunDnsLabels(t: InboundEditorView['t']) {
  return {
    label: t('coreEditor.inbound.tun.dns', { defaultValue: 'DNS' }),
    placeholder: t('coreEditor.inbound.tun.dnsHint', { defaultValue: 'One DNS server per line, e.g. 1.1.1.1' }),
    addPlaceholder: t('coreEditor.inbound.tun.dnsAddPlaceholder', { defaultValue: 'Add DNS server' }),
    itemsLabel: t('coreEditor.inbound.tun.dnsItems', { defaultValue: 'DNS servers' }),
    emptyMessage: t('coreEditor.inbound.tun.noDnsItems', { defaultValue: 'No DNS server added.' }),
  }
}

function tunRouteLabels(t: InboundEditorView['t']) {
  return {
    label: t('coreEditor.inbound.tun.autoSystemRoutingTable', { defaultValue: 'Auto System Routing Table' }),
    placeholder: t('coreEditor.inbound.tun.autoSystemRoutingTableHint', { defaultValue: 'One CIDR per line, e.g. 0.0.0.0/0' }),
    addPlaceholder: t('coreEditor.inbound.tun.autoRouteAddPlaceholder', { defaultValue: 'Add route CIDR' }),
    itemsLabel: t('coreEditor.inbound.tun.autoRouteItems', { defaultValue: 'Route CIDRs' }),
    emptyMessage: t('coreEditor.inbound.tun.noAutoRouteItems', { defaultValue: 'No route CIDR added.' }),
  }
}

const TUN_FIELD_LABELS = { gateway: tunGatewayLabels, dns: tunDnsLabels, autoSystemRoutingTable: tunRouteLabels } as const

function TunNetworkListField({ model, inbound, name }: InboundViewProps & { inbound: Inbound; name: TunNetworkField }) {
  const { label, ...labels } = TUN_FIELD_LABELS[name](model.t)
  return (
    <div className="grid gap-2">
      <FormLabel className="text-sm">{label}</FormLabel>
      <StringArrayPopoverInput {...labels} className="h-10"
        value={stringListFromUnknown((inbound as Partial<Record<TunNetworkField, unknown>>)[name])}
        addButtonLabel={model.t('coreEditor.inbound.tun.addItem', { defaultValue: 'Add' })}
        onChange={next => model.patchInbound({ [name]: next.length > 0 ? next : undefined } as Partial<Inbound>)}
      />
    </div>
  )
}

function TunOutboundInterfaceField({ model, inbound }: InboundViewProps & { inbound: Inbound }) {
  const current = (inbound as { autoOutboundsInterface?: unknown }).autoOutboundsInterface
  return (
    <div className="grid gap-2 sm:grid-cols-[128px_minmax(0,1fr)] sm:items-center">
      <FormLabel className="text-sm">{model.t('coreEditor.inbound.tun.autoOutboundsInterface', { defaultValue: 'Auto Outbounds Interface' })}</FormLabel>
      <Input dir="ltr" className="h-10" placeholder="auto" value={typeof current === 'string' ? current : ''} onChange={event => {
        const value = event.target.value
        model.patchInbound({ autoOutboundsInterface: value.trim() === '' ? undefined : value } as Partial<Inbound>)
      }} />
    </div>
  )
}

function TunInboundFields({ model }: InboundViewProps) {
  const { inbound } = model
  if (inbound?.protocol !== 'tun') return null
  return (
    <div className="grid gap-3 rounded-md border p-3 sm:col-span-2">
      <TunTextField model={model} name="tunName" />
      <TunTextField model={model} name="tunMtu" />
      <TunNetworkListField model={model} inbound={inbound} name="gateway" />
      <TunNetworkListField model={model} inbound={inbound} name="dns" />
      <TunNetworkListField model={model} inbound={inbound} name="autoSystemRoutingTable" />
      <TunOutboundInterfaceField model={model} inbound={inbound} />
    </div>
  )
}

function WireGuardInboundSettings({ model }: InboundViewProps) {
  const {
    form, inbound, patchInbound, t,
  } = model
  if (!(inbound && inbound.protocol !== 'unmanaged' && (!('transport' in inbound) || inbound.protocol === 'wireguard') && !isTunnelInboundProtocol(inbound.protocol))) return null
  return (
    <>{inbound.protocol === 'wireguard' && <WireguardInboundFields inbound={inbound} form={form} patchInbound={patchInbound} t={t} />}</>
  )
}

type InboundAccount = ReturnType<typeof userPassAccountsForUi>[number]
type InboundAccountMode = 'http' | 'mixed'
type InboundAccountsProps = InboundViewProps & { inbound: Inbound; mode: InboundAccountMode }

function shouldPatchInboundAccounts(inbound: Inbound, mode: InboundAccountMode): boolean {
  return mode === 'http' ? isHttpInboundProtocol(inbound.protocol) : isMixedLikeInboundProtocol(inbound.protocol)
}

function changeInboundAccounts(
  { mode, inbound, model }: InboundAccountsProps,
  transform: (current: InboundAccount[]) => InboundAccount[],
): void {
  if (!shouldPatchInboundAccounts(inbound, mode)) return
  const next = transform(userPassAccountsForUi(inbound))
  model.patchInbound({ accounts: next.length ? next : undefined } as Partial<Inbound>)
}

function editInboundAccount(props: InboundAccountsProps, index: number, patch: Partial<InboundAccount>): void {
  changeInboundAccounts(props, current => {
    current[index] = { ...current[index], ...patch }
    return current
  })
}

function setInboundAccountAuth(props: InboundAccountsProps, checked: boolean): void {
  const { mode, inbound, model } = props
  if (!shouldPatchInboundAccounts(inbound, mode)) return
  const existing = userPassAccountsForUi(inbound)
  const accounts = checked ? (existing.length > 0 ? existing : [generateMixedAccountCredentials()]) : undefined
  const fields = mode === 'mixed' ? { auth: checked ? 'password' : 'noauth', accounts } : { accounts }
  model.patchInbound(fields as Partial<Inbound>)
}

function inboundAccountLabels(t: InboundEditorView['t'], mode: InboundAccountMode) {
  if (mode === 'http') return {
    enabled: t('coreEditor.inbound.http.passwordEnabled', { defaultValue: 'Password' }),
    username: t('coreEditor.inbound.http.username', { defaultValue: 'Username' }),
    password: t('coreEditor.inbound.http.password', { defaultValue: 'Password' }),
    add: t('coreEditor.inbound.http.addAccount', { defaultValue: 'Add account' }),
    remove: t('coreEditor.inbound.http.removeAccount', { defaultValue: 'Remove account' }),
    empty: t('coreEditor.inbound.http.noAccounts', { defaultValue: 'No accounts yet.' }),
  }
  return {
    enabled: t('coreEditor.inbound.mixed.passwordEnabled', { defaultValue: 'Password' }),
    username: t('coreEditor.inbound.mixed.username', { defaultValue: 'Username' }),
    password: t('coreEditor.inbound.mixed.password', { defaultValue: 'Password' }),
    add: t('coreEditor.inbound.mixed.addAccount', { defaultValue: 'Add account' }),
    remove: t('coreEditor.inbound.mixed.removeAccount', { defaultValue: 'Remove account' }),
    empty: t('coreEditor.inbound.mixed.noAccounts', { defaultValue: 'No accounts yet.' }),
  }
}

type InboundAccountRowProps = InboundAccountsProps & { account: InboundAccount; index: number; removeLabel: string }

function InboundAccountRow(props: InboundAccountRowProps) {
  const { account, index, removeLabel } = props
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_44px] gap-2 p-2">
      <Input dir="ltr" className="h-9" value={account.user}
        onChange={event => editInboundAccount(props, index, { user: event.target.value })} />
      <PasswordInput dir="ltr" className="h-9" autoComplete="new-password" value={account.pass}
        onChange={event => editInboundAccount(props, index, { pass: event.target.value })} />
      <Button type="button" variant="ghost" size="icon" className="text-destructive hover:text-destructive size-9"
        title={removeLabel} aria-label={removeLabel}
        onClick={() => changeInboundAccounts(props, current => current.filter((_, position) => position !== index))}
      >
        <Trash2 className="size-4" aria-hidden />
      </Button>
    </div>
  )
}

function InboundAccounts(props: InboundAccountsProps) {
  const { inbound, mode, model } = props
  const accounts = userPassAccountsForUi(inbound)
  const labels = inboundAccountLabels(model.t, mode)
  return (
    <div className="space-y-2 sm:col-span-2">
      <div className="text-muted-foreground grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_44px] items-center gap-2 text-sm">
        <span>{labels.username}</span>
        <span>{labels.password}</span>
        <Button type="button" variant="outline" size="icon" className="size-9 justify-self-end"
          title={labels.add} aria-label={labels.add}
          onClick={() => changeInboundAccounts(props, current => [...current, generateMixedAccountCredentials()])}
        >
          <Plus className="size-4" aria-hidden />
        </Button>
      </div>
      <div className="rounded-md border">
        {accounts.length === 0 ? <div className="text-muted-foreground px-3 py-2 text-xs">{labels.empty}</div> : (
          <div className="divide-y">
            {accounts.map((account, index) => (
              <InboundAccountRow key={`${mode}-account-${index}`} {...props} account={account} index={index} removeLabel={labels.remove} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function InboundAccountToggle(props: InboundAccountsProps & { enabled: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <FormLabel className="text-sm font-medium">{inboundAccountLabels(props.model.t, props.mode).enabled}</FormLabel>
      <Switch checked={props.enabled} onCheckedChange={checked => setInboundAccountAuth(props, checked)} />
    </div>
  )
}

function HttpInboundFields({ model }: InboundViewProps) {
  const { inbound, patchInbound, t } = model
  if (!inbound || !isHttpInboundProtocol(inbound.protocol)) return null
  const enabled = userPassAccountsForUi(inbound).length > 0
  return (
    <>
      <div className="grid gap-3 rounded-md border p-3 sm:col-span-2">
        <div className="flex items-center justify-between gap-3">
          <FormLabel className="text-sm font-medium">{t('coreEditor.inbound.http.allowTransparent', { defaultValue: 'Allow Transparent' })}</FormLabel>
          <Switch checked={(inbound as { allowTransparent?: boolean }).allowTransparent === true}
            onCheckedChange={checked => patchInbound({ allowTransparent: checked } as Partial<Inbound>)} />
        </div>
        <InboundAccountToggle model={model} inbound={inbound} mode="http" enabled={enabled} />
      </div>
      {enabled && <InboundAccounts model={model} inbound={inbound} mode="http" />}
    </>
  )
}

function MixedInboundUdpSettings({ model, inbound }: InboundViewProps & { inbound: Inbound }) {
  const { patchInbound, t } = model
  const udp = (inbound as { udp?: boolean }).udp === true
  const ip = (inbound as Record<string, unknown>).ip
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <FormLabel className="text-sm font-medium">{t('coreEditor.inbound.mixed.udpEnabled', { defaultValue: 'Enabled UDP' })}</FormLabel>
        <Switch checked={udp} onCheckedChange={checked => patchInbound({ udp: checked } as Partial<Inbound>)} />
      </div>
      {udp && (
        <div className="grid gap-2 sm:grid-cols-[96px_minmax(0,1fr)] sm:items-center">
          <FormLabel className="text-sm">{t('coreEditor.inbound.mixed.ip', { defaultValue: 'IP' })}</FormLabel>
          <Input dir="ltr" className="h-10" value={typeof ip === 'string' ? ip : ''} onChange={event => {
            const value = event.target.value
            patchInbound({ ip: value.trim() === '' ? undefined : value } as Partial<Inbound>)
          }} />
        </div>
      )}
    </>
  )
}

function MixedInboundFields({ model }: InboundViewProps) {
  const { inbound } = model
  if (!inbound || !isMixedLikeInboundProtocol(inbound.protocol)) return null
  const enabled = (inbound as { auth?: string }).auth === 'password'
  return (
    <>
      <div className="grid gap-3 rounded-md border p-3 sm:col-span-2">
        <MixedInboundUdpSettings model={model} inbound={inbound} />
        <InboundAccountToggle model={model} inbound={inbound} mode="mixed" enabled={enabled} />
      </div>
      {enabled && <InboundAccounts model={model} inbound={inbound} mode="mixed" />}
    </>
  )
}

function SpecialInboundFields({ model }: InboundViewProps) {
  const {
    form, inbound, renderInboundFinalmask, renderInboundSockopt, sniffingFields,
    t, patchHysteriaServerSettings, hysteriaMasqueradeType,
  } = model
  const hysteriaSettings = { form, t, patchHysteriaServerSettings, hysteriaMasqueradeType, generatePassword }
  return (
    inbound && inbound.protocol !== 'unmanaged' && (!('transport' in inbound) || inbound.protocol === 'wireguard') && !isTunnelInboundProtocol(inbound.protocol) && (
      <Form {...form}>
        <form className="space-y-4" onSubmit={e => e.preventDefault()}>
          <div className="grid gap-3 sm:grid-cols-2">
            <InboundTagField model={model} />
            <InboundProtocolField model={model} />
            <InboundListenField model={model} />
            <SpecialInboundPortField model={model} />

            <TunInboundFields model={model} />

            <WireGuardInboundSettings model={model} />

            <HttpInboundFields model={model} />

            <MixedInboundFields model={model} />

            {renderInboundSockopt()}
            {renderInboundFinalmask()}
            {sniffingFields}
          </div>
        </form>
      </Form>
    )
  )
}

function InboundList({ model }: InboundViewProps) {
  const {
    columns, detailOpen, dialogMode, draftInbound,
    profile, setBlockAddWhileDraftOpen, setDetailOpen, setDialogMode,
    setDraftInbound, setEditOriginalInbound, setSelected, t,
    updateXrayProfile,
  } = model
  return (
    <CoreEditorDataTable
      columns={columns}
      data={profile.inbounds}
      validationCollection="inbounds"
      getSearchableText={inboundSearchHaystack}
      getRowId={(_row: Inbound, i: number) => String(i)}
      minRowCount={1}
      minRowCountMessage={t('coreEditor.inbound.keepAtLeastOne', {
        defaultValue: 'At least one inbound is required.',
      })}
      onRowClick={(_row, rowIndex) => {
        if (detailOpen && dialogMode === 'add' && draftInbound !== null) {
          setBlockAddWhileDraftOpen(true)
          return
        }
        const cloned = cloneInbound(profile.inbounds[rowIndex])
        setDraftInbound(cloned)
        setDialogMode('edit')
        setEditOriginalInbound(cloneInbound(cloned))
        setSelected(rowIndex)
        setDetailOpen(true)
      }}
      onRemoveRow={i => {
        updateXrayProfile(p => removeInbound(p, i))
        setSelected(0)
      }}
      onBulkRemove={indices => {
        const rm = new Set(indices)
        updateXrayProfile(p => ({ ...p, inbounds: p.inbounds.filter((_, idx) => !rm.has(idx)) }))
        setSelected(0)
      }}
      enableReorder
      onReorder={(from, to) => {
        updateXrayProfile(p => ({ ...p, inbounds: arrayMove(p.inbounds, from, to) }))
        setSelected(sel => remapIndexAfterArrayMove(sel, from, to))
      }}
      getRowActions={(_row, index) => [
        {
          key: 'duplicate',
          label: t('duplicate'),
          icon: <Copy className="size-4 shrink-0" />,
          onSelect: () => {
            updateXrayProfile(p => {
              const source = p.inbounds[index]
              if (!source) return p
              const duplicated = buildDuplicatedInbound(p, source)
              const next = [...p.inbounds]
              next.splice(index + 1, 0, duplicated)
              return { ...p, inbounds: next }
            })
            setSelected(index + 1)
          },
        },
      ]}
    />
  )
}

function InboundDetail({ model }: InboundViewProps) {
  const {
    commitAddInbound, commitEditInbound, detailOpen, dialogMode,
    draftInbound, editOriginalInbound, handleDetailOpenChange, inbound,
    initialDraftRef, isPortAutoGenerated, isTagAutoGenerated, selected,
    t,
  } = model
  return (
    <CoreEditorFormDialog
      isDialogOpen={detailOpen}
      onOpenChange={handleDetailOpenChange}
      initialData={
        dialogMode === 'add'
          ? (() => {
            const init = initialDraftRef.current ? JSON.parse(JSON.stringify(initialDraftRef.current)) : null
            if (init) {
              if (isTagAutoGenerated) delete init.tag
              if (isPortAutoGenerated) delete init.port
            }
            return init
          })()
          : (editOriginalInbound ?? null)
      }
      getCurrentData={() => {
        const cur = draftInbound ?? inbound
        const copy = cur ? JSON.parse(JSON.stringify(cur)) : null
        if (dialogMode === 'add' && copy) {
          if (isTagAutoGenerated) delete copy.tag
          if (isPortAutoGenerated) delete copy.port
        }
        return copy
      }}
      discardTitle={
        dialogMode === 'add' ? t('coreEditor.inbound.discardDraftTitle', { defaultValue: 'Discard new inbound?' }) : t('coreEditor.inbound.discardEditTitle', { defaultValue: 'Discard changes?' })
      }
      discardDescription={
        dialogMode === 'add'
          ? t('coreEditor.inbound.discardDraftDescription', { defaultValue: 'This inbound is not in the list yet. Close without adding it will discard your changes.' })
          : t('coreEditor.inbound.discardEditDescription', { defaultValue: 'Your modifications to this inbound will be lost if you close now.' })
      }
      discardActionLabel={t('coreEditor.inbound.discardDraftAction', { defaultValue: 'Discard' })}
      inlinePersistValidation={!(detailOpen && dialogMode === 'add')}
      persistValidationPathPrefix={detailOpen && dialogMode === 'edit' ? `/inbounds/${selected + 1}` : undefined}
      leadingIcon={dialogMode === 'add' ? <Plus className="h-5 w-5 shrink-0" /> : <Pencil className="h-5 w-5 shrink-0" />}
      title={dialogMode === 'add' ? t('coreEditor.inbound.dialogTitleAdd', { defaultValue: 'Add inbound' }) : t('coreEditor.inbound.dialogTitleEdit', { defaultValue: 'Edit inbound' })}
      size="md"
      footerExtra={
        dialogMode === 'add' && draftInbound ? (
          <Button type="button" className="sm:min-w-[88px]" onClick={commitAddInbound}>
            {t('coreEditor.inbound.addToList', { defaultValue: 'Add to list' })}
          </Button>
        ) : dialogMode === 'edit' ? (
          <Button type="button" className="sm:min-w-[88px]" onClick={commitEditInbound}>
            {t('modify')}
          </Button>
        ) : undefined
      }
    >
      {inbound?.protocol === 'unmanaged' && (
        <p className="text-muted-foreground text-sm">{t('coreEditor.inbound.unmanagedHint', { defaultValue: 'This inbound is managed as raw JSON in Advanced.' })}</p>
      )}
      <StreamInboundFields model={model} />
      <TunnelInboundFields model={model} />
      <SpecialInboundFields model={model} />
    </CoreEditorFormDialog>
  )
}

function InboundSupportingDialogs({ model }: InboundViewProps) {
  const {
    blockAddWhileDraftOpen, dir, form, isRealityScanOpen,
    patchInbound, realityScanTarget, setBlockAddWhileDraftOpen, setIsRealityScanOpen,
    setVlessAdvancedOpen, setVlessDecryptionJustGenerated, t, vlessAdvancedOpen,
    vlessAdvancedSeed,
  } = model
  return (
    <>
      <VlessAdvancedGenerationModal
        open={vlessAdvancedOpen}
        onOpenChange={setVlessAdvancedOpen}
        seedOptions={vlessAdvancedSeed}
        onSuccess={({ result, variant }) => {
          const dec = variant === 'mlkem768' ? result.mlkem768.decryption : result.x25519.decryption
          const enc = variant === 'mlkem768' ? result.mlkem768.encryption : result.x25519.encryption
          const encMethod = result.options.encryptionMethod
          const methodForm = VLESS_ENCRYPTION_METHODS.some(m => m.value === encMethod) ? encMethod : 'none'
          form.setValue('decryption', dec)
          form.setValue('encryption', enc)
          form.setValue('vlessEncryptionMethod', methodForm)
          patchInbound({ decryption: dec, encryption: enc } as Partial<Inbound>)
          setVlessDecryptionJustGenerated(true)
          toast.success(t('coreConfigModal.vlessEncryptionGenerated'))
        }}
      />
      <RealityScanDialog open={isRealityScanOpen} onOpenChange={setIsRealityScanOpen} initialTarget={realityScanTarget} />
      <AlertDialog open={blockAddWhileDraftOpen} onOpenChange={setBlockAddWhileDraftOpen}>
        <AlertDialogContent dir={dir}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('coreEditor.inbound.finishCurrentTitle', { defaultValue: 'Finish the current inbound first' })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('coreEditor.inbound.finishCurrentDescription', {
                defaultValue: 'Add it to the list, or close the dialog and discard the draft, before starting another inbound.',
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction type="button" className="sm:min-w-[88px]" onClick={() => setBlockAddWhileDraftOpen(false)}>
              {t('close', { defaultValue: 'Close' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
