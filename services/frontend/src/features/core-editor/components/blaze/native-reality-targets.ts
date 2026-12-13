import {
  realityDestination, realityPrivateKey, realityShortId, realityUserUuid,
} from './native-reality-fields'

type JsonRecord = Record<string, unknown>
const MARKER = '$waylane_protected'

export type NativeRealityTargetDraft = {
  targetIndex: number
  privateKey: string
  destination: string
  hasDestination: boolean
  shortIds: string[]
  vlessUserId: string
  vision?: boolean
  maxTimeDiff?: string
}

function record(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function protectedMarker(value: unknown): boolean {
  return record(value) && Object.keys(value).length === 1 && typeof value[MARKER] === 'string'
}

export function protectedRealityTargetDrafts(entries: unknown, listenerName: string): NativeRealityTargetDraft[] | null {
  if (!Array.isArray(entries)) return null
  const entry = entries.find(value => record(value) && value.name === listenerName)
  if (!record(entry) || !record(entry.protocol) || entry.protocol.type !== 'tls' ||
      !Array.isArray(entry.protocol.reality_targets) || entry.protocol.reality_targets.length === 0) return null

  const result: NativeRealityTargetDraft[] = []
  for (const [index, target] of entry.protocol.reality_targets.entries()) {
    if (!record(target) || target.target_index !== index || !record(target.fields)) return null
    const fields = target.fields
    const inner = fields.protocol
    if (!record(inner) || inner.type !== 'vless' || !protectedMarker(fields.private_key) ||
        fields.dest !== undefined && !protectedMarker(fields.dest) || !protectedMarker(inner.user_id)) return null

    const shortIds = fields.short_ids === undefined ? []
      : protectedMarker(fields.short_ids) ? ['']
        : Array.isArray(fields.short_ids) && fields.short_ids.length > 0 && fields.short_ids.every(protectedMarker)
          ? fields.short_ids.map(() => '') : null
    if (shortIds === null) return null

    const draft: NativeRealityTargetDraft = {
      targetIndex: index, privateKey: '', destination: '', hasDestination: fields.dest !== undefined,
      shortIds, vlessUserId: '',
    }
    if (typeof fields.vision === 'boolean') draft.vision = fields.vision
    if (typeof fields.max_time_diff === 'number' && Number.isSafeInteger(fields.max_time_diff) &&
        fields.max_time_diff >= 0 && fields.max_time_diff <= 86400000) {
      draft.maxTimeDiff = String(fields.max_time_diff)
    }
    result.push(draft)
  }
  return result
}

export function validRealityTargetDrafts(drafts: NativeRealityTargetDraft[]): boolean {
  return drafts.every(target =>
    (!target.privateKey || realityPrivateKey(target.privateKey)) &&
    (!target.destination || target.hasDestination && realityDestination(target.destination)) &&
    target.shortIds.every(value => !value || realityShortId(value)) &&
    (!target.vlessUserId || realityUserUuid(target.vlessUserId)) &&
    (target.maxTimeDiff === undefined ||
      /^\d+$/.test(target.maxTimeDiff) && Number.isSafeInteger(Number(target.maxTimeDiff)) &&
      Number(target.maxTimeDiff) >= 0 && Number(target.maxTimeDiff) <= 86400000)
  )
}

export function applyProtectedRealityTargetDrafts(
  entries: unknown, listenerName: string, drafts: NativeRealityTargetDraft[],
): JsonRecord[] | null {
  if (!Array.isArray(entries) || !validRealityTargetDrafts(drafts)) return null
  const next = JSON.parse(JSON.stringify(entries)) as unknown
  if (!Array.isArray(next)) return null
  const entry = next.find(value => record(value) && value.name === listenerName)
  if (!record(entry) || !record(entry.protocol) || !Array.isArray(entry.protocol.reality_targets) ||
      entry.protocol.reality_targets.length !== drafts.length) return null

  for (const [index, draft] of drafts.entries()) {
    if (draft.targetIndex !== index) return null
    const target = entry.protocol.reality_targets[index]
    if (!record(target) || target.target_index !== index || !record(target.fields)) return null
    const fields = target.fields
    const inner = fields.protocol
    if (!record(inner) || inner.type !== 'vless' ||
        !protectedMarker(fields.private_key) || !protectedMarker(inner.user_id)) return null

    if (draft.privateKey) fields.private_key = draft.privateKey
    if (draft.hasDestination !== (fields.dest !== undefined) ||
        draft.hasDestination && !protectedMarker(fields.dest) ||
        draft.destination && !draft.hasDestination) return null
    if (draft.destination) fields.dest = draft.destination
    if (draft.vlessUserId) {
      if (!protectedMarker(inner.user_id)) return null
      inner.user_id = draft.vlessUserId
    }

    if (fields.short_ids === undefined) {
      if (draft.shortIds.length !== 0) return null
    } else if (protectedMarker(fields.short_ids)) {
      if (draft.shortIds.length !== 1) return null
      if (draft.shortIds[0]) fields.short_ids = draft.shortIds[0]
    } else if (Array.isArray(fields.short_ids) && fields.short_ids.length === draft.shortIds.length &&
      fields.short_ids.every(protectedMarker)) {
      fields.short_ids = fields.short_ids.map((value, index) => draft.shortIds[index] || value)
    } else return null

    if (draft.vision !== undefined) {
      if (typeof fields.vision !== 'boolean') return null
      fields.vision = draft.vision
    }
    if (draft.maxTimeDiff !== undefined) {
      if (typeof fields.max_time_diff !== 'number') return null
      fields.max_time_diff = Number(draft.maxTimeDiff)
    }
  }
  return next as JsonRecord[]
}
