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

/** A previously staged replacement is operator-supplied, never a recovered native secret. */
function protectedOrStaged(value: unknown, validate: (value: string) => boolean): boolean {
  return protectedMarker(value) || typeof value === 'string' && validate(value)
}

function stagedValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function allowedShortIds(value: unknown): boolean {
  return protectedOrStaged(value, realityShortId) ||
    Array.isArray(value) && value.length > 0 &&
    value.every(item => protectedOrStaged(item, realityShortId))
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
    if (!record(inner) || inner.type !== 'vless' ||
        !protectedOrStaged(fields.private_key, realityPrivateKey) ||
        fields.dest !== undefined && !protectedOrStaged(fields.dest, realityDestination) ||
        !protectedOrStaged(inner.user_id, realityUserUuid) ||
        fields.short_ids !== undefined && !allowedShortIds(fields.short_ids)) return null

    const shortIds = fields.short_ids === undefined ? []
      : Array.isArray(fields.short_ids)
        ? fields.short_ids.map(stagedValue)
        : [stagedValue(fields.short_ids)]
    if (shortIds === null) return null

    const draft: NativeRealityTargetDraft = {
      targetIndex: index, privateKey: stagedValue(fields.private_key),
      destination: stagedValue(fields.dest), hasDestination: fields.dest !== undefined,
      shortIds, vlessUserId: stagedValue(inner.user_id),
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
        !protectedOrStaged(fields.private_key, realityPrivateKey) ||
        !protectedOrStaged(inner.user_id, realityUserUuid)) return null

    if (draft.privateKey) fields.private_key = draft.privateKey
    if (draft.hasDestination !== (fields.dest !== undefined) ||
        draft.hasDestination && !protectedOrStaged(fields.dest, realityDestination) ||
        draft.destination && !draft.hasDestination) return null
    if (draft.destination) fields.dest = draft.destination
    if (draft.vlessUserId) {
      if (!protectedOrStaged(inner.user_id, realityUserUuid)) return null
      inner.user_id = draft.vlessUserId
    }

    if (fields.short_ids === undefined) {
      if (draft.shortIds.length !== 0) return null
    } else if (protectedOrStaged(fields.short_ids, realityShortId)) {
      if (draft.shortIds.length !== 1) return null
      if (draft.shortIds[0]) fields.short_ids = draft.shortIds[0]
    } else if (Array.isArray(fields.short_ids) && fields.short_ids.length === draft.shortIds.length &&
      fields.short_ids.every(value => protectedOrStaged(value, realityShortId))) {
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
