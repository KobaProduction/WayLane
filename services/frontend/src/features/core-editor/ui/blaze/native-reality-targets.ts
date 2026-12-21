import { isProjectedTarget } from '../../lib/blaze-json-targets'
import {
  realityDestination, realityPrivateKey, realityShortId, realityUserUuid,
} from '../../model/blaze/native-reality-fields'

type JsonRecord = Record<string, unknown>
type GuardedRealityDocument = JsonRecord & { version: 1; inbounds: JsonRecord }
const MARKER = '$waylane_protected'

export type NativeRealityTargetDraft = {
  targetIndex: number
  privateKey: string
  destination: string
  hasDestination: boolean
  shortIds: string[]
  managed?: boolean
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
function protectedOrStaged(value: unknown, validate: (value: string) => boolean, allowStaged = true): boolean {
  return protectedMarker(value) || allowStaged && typeof value === 'string' && validate(value)
}

function stagedValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function allowedShortIds(value: unknown, allowStaged: boolean): boolean {
  return protectedOrStaged(value, realityShortId, allowStaged) ||
    Array.isArray(value) && value.length > 0 &&
    value.every(item => protectedOrStaged(item, realityShortId, allowStaged))
}

function isGuardedRealityDocument(document: unknown): document is GuardedRealityDocument {
  return record(document) && document.version === 1 && record(document.inbounds)
}

export function findGuardedTargets(document: GuardedRealityDocument, listenerName: string): unknown[] | null {
  if (!Object.prototype.hasOwnProperty.call(document.inbounds, listenerName)) return null
  const inbound = document.inbounds[listenerName]
  if (!record(inbound) || !record(inbound.protocol) || inbound.protocol.type !== 'tls') return null
  const targets = inbound.protocol.reality_targets
  return Array.isArray(targets) && targets.length > 0 ? targets : null
}

function protectedTarget(target: unknown, index: number, allowStaged = true) {
  if (!isProjectedTarget(target, index)) return null
  const fields = target.fields
  const inner = fields.protocol
  if (!record(inner) || inner.type !== 'vless') return null
  if (!protectedOrStaged(fields.private_key, realityPrivateKey, allowStaged)) return null
  if (inner.managed_users === true ? 'user_id' in inner : !protectedOrStaged(inner.user_id, realityUserUuid, allowStaged)) return null
  return { fields, inner }
}

function stagedShortIds(value: unknown): string[] {
  return value === undefined ? [] : Array.isArray(value) ? value.map(stagedValue) : [stagedValue(value)]
}

const MAX_CLOCK_TOLERANCE = 86400000
function clockToleranceIsValid(value: number) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_CLOCK_TOLERANCE
}

function prefillTarget(target: unknown, index: number, allowStaged: boolean): NativeRealityTargetDraft | null {
  const projection = protectedTarget(target, index, allowStaged)
  if (!projection) return null
  const { fields, inner } = projection
  if (fields.dest !== undefined && !protectedOrStaged(fields.dest, realityDestination, allowStaged)) return null
  if (fields.short_ids !== undefined && !allowedShortIds(fields.short_ids, allowStaged)) return null
  const draft: NativeRealityTargetDraft = {
    ...(inner.managed_users === true && { managed: true }),
    targetIndex: index, privateKey: stagedValue(fields.private_key),
    destination: stagedValue(fields.dest), hasDestination: fields.dest !== undefined,
    shortIds: stagedShortIds(fields.short_ids), vlessUserId: stagedValue(inner.user_id),
  }
  if (typeof fields.vision === 'boolean') draft.vision = fields.vision
  if (typeof fields.max_time_diff === 'number' && clockToleranceIsValid(fields.max_time_diff)) {
    draft.maxTimeDiff = String(fields.max_time_diff)
  }
  return draft
}

export function protectedRealityTargetDrafts(
  document: unknown, listenerName: string, allowStaged = true,
): NativeRealityTargetDraft[] | null {
  if (!isGuardedRealityDocument(document)) return null
  const targets = findGuardedTargets(document, listenerName)
  if (!targets) return null
  const drafts = targets.map((target, index) => prefillTarget(target, index, allowStaged))
  return drafts.every(draft => draft !== null) ? drafts : null
}

export function validRealityTargetDrafts(drafts: NativeRealityTargetDraft[]): boolean {
  return drafts.every(target =>
    (!target.privateKey || realityPrivateKey(target.privateKey)) &&
    (!target.destination || target.hasDestination && realityDestination(target.destination)) &&
    target.shortIds.every(value => !value || realityShortId(value)) &&
    (!target.vlessUserId || (!target.managed && realityUserUuid(target.vlessUserId))) &&
    (target.maxTimeDiff === undefined || /^\d+$/.test(target.maxTimeDiff) && clockToleranceIsValid(Number(target.maxTimeDiff)))
  )
}

function applyDestination(fields: JsonRecord, draft: NativeRealityTargetDraft) {
  if (draft.hasDestination !== (fields.dest !== undefined)) return false
  if (draft.hasDestination && !protectedOrStaged(fields.dest, realityDestination)) return false
  if (draft.destination && !draft.hasDestination) return false
  if (draft.destination) fields.dest = draft.destination
  return true
}

function applyShortIds(fields: JsonRecord, replacements: string[]) {
  const current = fields.short_ids
  if (current === undefined) return replacements.length === 0
  if (protectedOrStaged(current, realityShortId)) {
    if (replacements.length !== 1) return false
    if (replacements[0]) fields.short_ids = replacements[0]
    return true
  }
  if (!Array.isArray(current) || current.length !== replacements.length ||
      !current.every(value => protectedOrStaged(value, realityShortId))) return false
  fields.short_ids = current.map((value, index) => replacements[index] || value)
  return true
}

function applyNativeTiming(fields: JsonRecord, draft: NativeRealityTargetDraft) {
  if (draft.vision !== undefined) {
    if (typeof fields.vision !== 'boolean') return false
    fields.vision = draft.vision
  }
  if (draft.maxTimeDiff !== undefined) {
    if (typeof fields.max_time_diff !== 'number') return false
    fields.max_time_diff = Number(draft.maxTimeDiff)
  }
  return true
}

function applyTargetDraft(target: unknown, index: number, draft: NativeRealityTargetDraft) {
  const projection = protectedTarget(target, index)
  if (draft.targetIndex !== index || !projection) return false
  const { fields, inner } = projection
  if (draft.privateKey) fields.private_key = draft.privateKey
  if (draft.vlessUserId && inner.managed_users === true) return false
  if (draft.vlessUserId) inner.user_id = draft.vlessUserId
  return applyDestination(fields, draft) && applyShortIds(fields, draft.shortIds) && applyNativeTiming(fields, draft)
}

export function applyProtectedRealityTargetDrafts(
  document: unknown, listenerName: string, drafts: NativeRealityTargetDraft[],
): GuardedRealityDocument | null {
  if (!isGuardedRealityDocument(document) || !validRealityTargetDrafts(drafts)) return null
  const next = structuredClone(document)
  const targets = findGuardedTargets(next, listenerName)
  if (!targets || targets.length !== drafts.length) return null
  return drafts.every((draft, index) => applyTargetDraft(targets[index], index, draft)) ? next : null
}
