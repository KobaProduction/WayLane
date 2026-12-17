import type { JsonValue } from '@waylane/wireguard-config-kit'
import {
  createDefaultWireGuardCoreDraft,
  generateWireGuardCoreConfigJsonFromDraft,
  syncWireGuardCoreDraftPublicKey,
  validateWireGuardCoreConfig,
  validateWireGuardCoreDraft,
} from '@waylane/wireguard-config-kit'
import type { WireGuardCoreConfig, WireGuardCoreDraft, WireGuardValidationIssue } from '@waylane/wireguard-config-kit'
import { validateCoreConfig } from '@waylane/core-kit'
import { validateAmneziaSettings } from '@/entities/core-config'

const knownConfigKeys = new Set(['interface_name', 'private_key', 'pre_shared_key', 'listen_port', 'address', 'peers'])

function validateWireGuardMtu(config: Record<string, unknown>): WireGuardValidationIssue[] {
  if (!Object.prototype.hasOwnProperty.call(config, 'mtu')) return []
  const mtu = config.mtu
  if (typeof mtu === 'number' && Number.isInteger(mtu) && mtu >= 576 && mtu <= 9000) return []
  return [{ path: '/mtu', code: 'WG_MTU_INVALID', message: 'MTU must be an integer between 576 and 9000.' }]
}

function preserveExtraConfig(config: WireGuardCoreConfig): Record<string, JsonValue> {
  const extra: Record<string, JsonValue> = {}
  for (const [key, value] of Object.entries(config)) {
    if (!knownConfigKeys.has(key)) extra[key] = value as JsonValue
  }
  return extra
}

function editableWireGuardDraft(config: WireGuardCoreConfig): WireGuardCoreDraft {
  return syncWireGuardCoreDraftPublicKey({
    interfaceName: config.interface_name,
    privateKey: config.private_key,
    publicKey: '',
    preSharedKey: typeof config.pre_shared_key === 'string' ? config.pre_shared_key : '',
    listenPort: config.listen_port,
    address: [...config.address],
    extra: preserveExtraConfig(config),
  })
}

export function wireGuardConfigToDraft(raw: unknown): { ok: true; draft: WireGuardCoreDraft } | { ok: false; message: string } {
  const result = validateWireGuardCoreConfig(raw)
  if (!result.ok) {
    const first = result.issues[0]
    return { ok: false, message: first ? `${first.path}: ${first.message}` : 'Invalid WireGuard config' }
  }
  const mtuIssues = validateWireGuardMtu(result.config)
  if (mtuIssues.length > 0) return { ok: false, message: `${mtuIssues[0].path}: ${mtuIssues[0].message}` }
  return { ok: true, draft: editableWireGuardDraft(result.config as WireGuardCoreConfig) }
}

export function createNewWireGuardDraft(): WireGuardCoreDraft {
  return createDefaultWireGuardCoreDraft()
}

export function draftToPersistedConfig(draft: WireGuardCoreDraft): Record<string, unknown> {
  const json = generateWireGuardCoreConfigJsonFromDraft(draft)
  const config = JSON.parse(json) as Record<string, unknown>
  // Peer data belongs to the backend, including values from legacy configs or raw JSON.
  delete config.peers
  return config
}

function draftGenerationIssue(error: unknown): WireGuardValidationIssue {
  const rawMessage = error instanceof Error ? error.message : String(error)
  const match = rawMessage.match(/^(\/[^:]*):\s*(.+)$/)
  return {
    path: match?.[1] ?? '/',
    code: 'WG_FORM_CONFIG_GENERATION_INVALID',
    message: match?.[2] ?? rawMessage,
  }
}

export function validateWireGuardDraftForSave(draft: WireGuardCoreDraft) {
  const issues = [...validateWireGuardCoreDraft(draft), ...validateWireGuardMtu(draft.extra), ...validateAmneziaSettings(draft)]
  if (issues.length > 0) {
    return { ok: false as const, issues }
  }
  let config: Record<string, unknown>
  try {
    config = draftToPersistedConfig(draft)
  } catch (error) {
    return { ok: false as const, issues: [draftGenerationIssue(error)] }
  }
  return validateCoreConfig('wg', config)
}

/** Draft issues + core-kit validation in one step for saves. */
export function getWireGuardPersistConfig(draft: WireGuardCoreDraft) {
  const issues = [...validateWireGuardCoreDraft(draft), ...validateWireGuardMtu(draft.extra), ...validateAmneziaSettings(draft)]
  if (issues.length > 0) {
    return { ok: false as const, draftIssues: issues }
  }
  let config: Record<string, unknown>
  try {
    config = draftToPersistedConfig(draft)
  } catch (error) {
    return { ok: false as const, draftIssues: [draftGenerationIssue(error)] }
  }
  const r = validateCoreConfig('wg', config)
  if (!r.ok) {
    return { ok: false as const, kitIssues: r.issues }
  }
  return { ok: true as const, config: r.config as Record<string, unknown> }
}
