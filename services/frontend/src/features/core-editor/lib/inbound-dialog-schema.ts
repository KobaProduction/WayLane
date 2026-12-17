import { getInboundFormCapabilities } from '@waylane/xray-config-kit'
import type { TFunction } from 'i18next'
import { z } from 'zod'
import { parseWireguardInboundPort, parseWireguardKey, parseWireguardMtuInput, parseWireguardReservedInput } from './wireguard-xray-fields'
import { isValidXrayPortList } from './xray-port-list-validation'
import { validateMldsa65Seed, validateMldsa65Verify } from '@/entities/core-config'
type Caps = ReturnType<typeof getInboundFormCapabilities>

/** Must match `securityFieldName('serverNames')` in xray-inbounds-section (`sec_${jsonKey}`). */
export const INBOUND_FORM_FIELD_SEC_SERVER_NAMES = 'sec_serverNames' as const

/** Must match `securityFieldName('target')` for REALITY. */
export const INBOUND_FORM_FIELD_SEC_TARGET = 'sec_target' as const

export const INBOUND_FORM_FIELD_SEC_MLDSA65_SEED = 'sec_mldsa65Seed' as const
export const INBOUND_FORM_FIELD_SEC_MLDSA65_VERIFY = 'sec_mldsa65Verify' as const

/** WireGuard form keys to `form.trigger` before commit, besides `protocol`, `tag` and `port`. */
export const WIREGUARD_INBOUND_FORM_FIELDS = ['wgSecretKey', 'wgMtu', 'wgReserved'] as const

/** Form keys to `form.trigger` when validating REALITY before commit (matches Zod `path` entries). */
export function realityInboundZodTriggerFieldNames(): string[] {
  return [
    INBOUND_FORM_FIELD_SEC_SERVER_NAMES,
    'sec_privateKey',
    'sec_shortIds',
    'sec_shortId',
    INBOUND_FORM_FIELD_SEC_TARGET,
    'sec_xver',
    INBOUND_FORM_FIELD_SEC_MLDSA65_SEED,
    INBOUND_FORM_FIELD_SEC_MLDSA65_VERIFY,
  ]
}

type FormData = Record<string, unknown>
type RefineContext = z.RefinementCtx

function issue(ctx: RefineContext, field: string, message: string): void {
  ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: [field] })
}

function requiredLabel(t: TFunction, label: string): string {
  return t('validation.required', { field: label, defaultValue: `${label} is required` })
}

function stringField(data: FormData, key: string): string {
  const value = data[key]
  return typeof value === 'string' ? value : ''
}

function trimField(data: FormData, key: string): string {
  return stringField(data, key).trim()
}

function parseRealityNames(raw: string): string[] | null {
  const list = raw.trim()
  if (list.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(list)
      return Array.isArray(parsed) ? parsed.map(item => String(item ?? '').trim()) : null
    } catch {
      // The text editor also accepts a comma- or newline-separated list.
    }
  }
  return raw.split(/(?:,|\n)/).map(part => part.trim())
}

/** Flags blank REALITY name slots (including a trailing comma or an empty array entry). */
export function validateRealityServerNamesFormRaw(raw: unknown, t: TFunction): string | undefined {
  const text = raw == null ? '' : String(raw)
  if (!text.trim()) return t('coreEditor.inbound.validation.realityServerNamesRequired', {
    defaultValue: 'REALITY requires at least one server name.',
  })
  const names = parseRealityNames(text)
  if (!names) return t('coreEditor.inbound.validation.realityServerNamesFormat', {
    defaultValue: 'REALITY server names must be a list of non-empty strings.',
  })
  if (names.some(name => name.length === 0)) return t('coreEditor.inbound.validation.realityServerNamesNoEmpty', {
    defaultValue: 'Each REALITY server name must be non-empty; remove blank lines or extra commas.',
  })
  return undefined
}

function validateInboundPort(data: FormData, ctx: RefineContext, t: TFunction): void {
  // WireGuard takes exactly one port and has a dedicated validator below.
  if (trimField(data, 'protocol') === 'wireguard') return
  const port = trimField(data, 'port')
  if (!port || isValidXrayPortList(port)) return
  issue(ctx, 'port', t('coreEditor.inbound.validation.portRange', {
    defaultValue: 'Port must be a port number or list like 443, 1000-2000,444.',
  }))
}

function requireRealityFields(data: FormData, ctx: RefineContext, t: TFunction): void {
  const namesMessage = validateRealityServerNamesFormRaw(data[INBOUND_FORM_FIELD_SEC_SERVER_NAMES], t)
  if (namesMessage) issue(ctx, INBOUND_FORM_FIELD_SEC_SERVER_NAMES, namesMessage)
  // Confirmed presets keep the private key encrypted on Backend.
  if (data.realityKeyMode !== 'preset' && !trimField(data, 'sec_privateKey')) {
    issue(ctx, 'sec_privateKey', requiredLabel(t, t('coreEditor.field.privateKey', { defaultValue: 'Private Key' })))
  }
  if (!trimField(data, 'sec_shortIds') && !trimField(data, 'sec_shortId')) {
    issue(ctx, 'sec_shortIds', requiredLabel(t, t('coreEditor.field.shortIds', { defaultValue: 'Short IDs' })))
  }
  if (!trimField(data, INBOUND_FORM_FIELD_SEC_TARGET)) {
    issue(ctx, INBOUND_FORM_FIELD_SEC_TARGET, requiredLabel(t, t('coreEditor.field.realityTarget', { defaultValue: 'REALITY target' })))
  }
}

function validateRealityXver(data: FormData, ctx: RefineContext, t: TFunction): void {
  const raw = trimField(data, 'sec_xver')
  if (!raw) return
  const value = Number(raw)
  if (Number.isFinite(value) && Number.isInteger(value) && value >= 0) return
  issue(ctx, 'sec_xver', t('coreEditor.inbound.validation.realityXverRange', {
    defaultValue: 'REALITY xver must be a non-negative whole number.',
  }))
}

function validateRealityMldsaSeed(seed: string, privateKey: string, ctx: RefineContext, t: TFunction): void {
  if (!seed) return
  if (!validateMldsa65Seed(seed).ok) {
    issue(ctx, INBOUND_FORM_FIELD_SEC_MLDSA65_SEED, t('coreEditor.inbound.validation.mldsa65SeedInvalid', {
      defaultValue: 'ML-DSA-65 seed must be a 32-byte URL-safe Base64 value.',
    }))
  }
  if (seed === privateKey) {
    issue(ctx, INBOUND_FORM_FIELD_SEC_MLDSA65_SEED, t('coreEditor.inbound.validation.mldsa65SeedReusesPrivateKey', {
      defaultValue: 'ML-DSA-65 seed must not be the same as the REALITY private key.',
    }))
  }
}

function validateRealityMldsaPair(data: FormData, ctx: RefineContext, t: TFunction): void {
  if (data.realityKeyMode === 'preset') return
  const seed = trimField(data, INBOUND_FORM_FIELD_SEC_MLDSA65_SEED)
  const verify = trimField(data, INBOUND_FORM_FIELD_SEC_MLDSA65_VERIFY)
  if (verify && !seed) {
    issue(ctx, INBOUND_FORM_FIELD_SEC_MLDSA65_VERIFY, t('coreEditor.inbound.validation.mldsa65VerifyRequiresSeed', {
      defaultValue: 'ML-DSA-65 verify requires a matching seed on the server. Generate a pair or clear verify.',
    }))
  }
  validateRealityMldsaSeed(seed, trimField(data, 'sec_privateKey'), ctx, t)
  if (verify && !validateMldsa65Verify(verify).ok) {
    issue(ctx, INBOUND_FORM_FIELD_SEC_MLDSA65_VERIFY, t('coreEditor.inbound.validation.mldsa65VerifyInvalid', {
      defaultValue: 'ML-DSA-65 verify must be a 1952-byte URL-safe Base64 public key.',
    }))
  }
}

function validateReality(data: FormData, ctx: RefineContext, t: TFunction): void {
  if (data.security !== 'reality') return
  requireRealityFields(data, ctx, t)
  validateRealityXver(data, ctx, t)
  validateRealityMldsaPair(data, ctx, t)
}

function validateTun(data: FormData, ctx: RefineContext, t: TFunction): void {
  if (trimField(data, 'protocol') !== 'tun') return
  if (!trimField(data, 'tunName')) {
    issue(ctx, 'tunName', requiredLabel(t, t('coreEditor.inbound.tun.name', { defaultValue: 'Interface Name' })))
  }
  const rawMtu = trimField(data, 'tunMtu')
  if (!rawMtu) {
    issue(ctx, 'tunMtu', requiredLabel(t, t('coreEditor.inbound.tun.mtu', { defaultValue: 'MTU' })))
    return
  }
  const mtu = Number(rawMtu)
  if (!Number.isFinite(mtu) || !Number.isInteger(mtu) || mtu <= 0) {
    issue(ctx, 'tunMtu', t('coreEditor.inbound.validation.tunMtuRange', {
      defaultValue: 'MTU must be a positive whole number.',
    }))
  }
}

function validateWireguardSecretKey(data: FormData, ctx: RefineContext, t: TFunction): void {
  const key = trimField(data, 'wgSecretKey')
  if (!key) {
    issue(ctx, 'wgSecretKey', requiredLabel(t, t('coreEditor.inbound.wireguard.secretKey', { defaultValue: 'Secret Key' })))
  } else if (parseWireguardKey(key) === null) {
    issue(ctx, 'wgSecretKey', t('coreEditor.inbound.wireguard.validation.secretKeyInvalid', {
      defaultValue: 'Secret key must be a 32-byte WireGuard key (base64 or 64 hex characters).',
    }))
  }
}

function validateWireguard(data: FormData, ctx: RefineContext, t: TFunction): void {
  if (trimField(data, 'protocol') !== 'wireguard') return
  validateWireguardSecretKey(data, ctx, t)
  if (parseWireguardInboundPort(data.port) === null) {
    issue(ctx, 'port', t('coreEditor.inbound.wireguard.validation.portSingle', { defaultValue: 'WireGuard needs one port from 1 to 65535.' }))
  }
  if (!parseWireguardMtuInput(stringField(data, 'wgMtu')).ok) {
    issue(ctx, 'wgMtu', t('coreEditor.inbound.wireguard.validation.mtuRange', { defaultValue: 'MTU must be a whole number from 576 to 9000.' }))
  }
  if (!parseWireguardReservedInput(stringField(data, 'wgReserved')).ok) {
    issue(ctx, 'wgReserved', t('coreEditor.inbound.wireguard.validation.reservedFormat', {
      defaultValue: 'Reserved must be three numbers from 0 to 255, for example 1, 2, 3.',
    }))
  }
}

function validateTunnel(data: FormData, ctx: RefineContext, t: TFunction): void {
  const protocol = trimField(data, 'protocol')
  if (protocol !== 'tunnel' && protocol !== 'dokodemo-door') return
  const raw = trimField(data, 'tunnelRewritePort')
  if (!raw) {
    const label = t('coreEditor.inbound.tunnel.destinationPort', { defaultValue: 'Destination port' })
    issue(ctx, 'tunnelRewritePort', requiredLabel(t, label))
    return
  }
  const value = Number(raw)
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0 || value > 65535) {
    issue(ctx, 'tunnelRewritePort', t('coreEditor.inbound.validation.destinationPortRange', {
      defaultValue: 'Destination port must be a whole number from 0 to 65535.',
    }))
  }
}

function inboundDialogBase(caps: Caps, t: TFunction) {
  const allowedProtocols = caps.protocolOrder.filter(protocol => caps.protocols[protocol])
  const protocolLabel = t('coreEditor.field.protocol', { defaultValue: 'Protocol' })
  const tagLabel = t('coreEditor.field.tag', { defaultValue: 'Tag' })
  return z.object({
    protocol: z.string().min(1, requiredLabel(t, protocolLabel))
      .refine(value => allowedProtocols.includes(value as (typeof allowedProtocols)[number]), {
        message: t('coreEditor.inbound.validation.protocolInvalid', { defaultValue: 'Select a valid protocol.' }),
      }),
    tag: z.string().refine(value => value.trim().length > 0, { message: requiredLabel(t, tagLabel) }),
    port: z.string().optional(),
  }).passthrough()
}

/** Basics validated like host port/remark: required fields + numeric port range. Dynamic form keys pass through. */
export function createInboundDialogSchema(caps: Caps, t: TFunction) {
  return inboundDialogBase(caps, t)
    .superRefine((data, ctx) => validateInboundPort(data, ctx, t))
    .superRefine((data, ctx) => validateReality(data, ctx, t))
    .superRefine((data, ctx) => validateTun(data, ctx, t))
    .superRefine((data, ctx) => validateWireguard(data, ctx, t))
    .superRefine((data, ctx) => validateTunnel(data, ctx, t))
}
