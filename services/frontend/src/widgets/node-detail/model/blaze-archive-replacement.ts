import type { CoreNightlyStatus, CoreVersionOption } from '@/features/manage-core-versions'

export const BLAZE_ARCHIVE_PROVIDER = 'github_linux_amd64_archive_v1'

export type ArchiveRelease = {
  provider: typeof BLAZE_ARCHIVE_PROVIDER
  id: string
  tag: string
  version: string
  source_sha: string
  published_at: string
  archive_digest: string
  status: 'preparable' | 'incompatible_node'
}
export type ArchiveCatalog = {
  catalog_revision: string
  observed_at: string
  status: 'ready' | 'unavailable'
  releases: ArchiveRelease[]
  officialOptions?: CoreVersionOption[]
  nightly?: CoreNightlyStatus
}
export type ReplacementPhase = 'preparing' | 'prepared' | 'confirming' | 'reconciling' | 'running' | 'failed' | 'expired' | 'rolled_back' | 'rollback_unknown'

export type BlazeReplacement = {
  operation_id: string
  node_uuid: string
  phase: ReplacementPhase
  fingerprint: string
  activation_ready: boolean
  release_id: string
  version: string
  base_generation: number
  base_profile_revision: number
  expires_at: string
  archive_digest: string
  reason?: string | null
  result_generation: number | null
  result_profile_revision: number | null
  result_epoch: string | null
}
export type ReplacementFence = { expected_generation: number; expected_profile_revision: number }
export type PrepareReplacement = ReplacementFence & {
  release_id: string
  catalog_revision: string
  expected_digest: string
}

type RuntimeState = {
  status?: string; generation: number; applied_generation?: number | null; reported_at?: string | null
  reported_version?: string | null; execution_provider?: string | null; archive_digest?: string | null
}
type ProfileState = { configured: boolean; revision: number; applied_revision?: number | null; generation?: number | null; status?: string }

const phases = new Set<unknown>(['preparing', 'prepared', 'confirming', 'reconciling', 'running', 'failed', 'expired', 'rolled_back', 'rollback_unknown'])
const safeOpaque = /^[A-Za-z0-9._:-]{1,128}$/
const digest = /^sha256:[0-9a-f]{64}$/

function record(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
}
function opaque(value: unknown): value is string {
  return typeof value === 'string' && safeOpaque.test(value)
}
function stamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}
function sequence(value: unknown, min = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min
}

function archiveRelease(raw: unknown): raw is ArchiveRelease {
  if (!record(raw) || raw.provider !== BLAZE_ARCHIVE_PROVIDER || !opaque(raw.id)) return false
  if (!opaque(raw.tag) || !opaque(raw.version) || !stamp(raw.published_at)) return false
  if (typeof raw.source_sha !== 'string' || !/^[0-9a-f]{40}$/.test(raw.source_sha)) return false
  if (typeof raw.archive_digest !== 'string' || !digest.test(raw.archive_digest)) return false
  return raw.status === 'preparable' || raw.status === 'incompatible_node'
}

export function parseArchiveCatalog(raw: unknown): ArchiveCatalog | null {
  if (!record(raw) || !opaque(raw.catalog_revision) || !stamp(raw.observed_at)) return null
  if (raw.status !== 'ready' && raw.status !== 'unavailable') return null
  if (!Array.isArray(raw.releases) || !raw.releases.every(archiveRelease)) return null
  if (new Set(raw.releases.map(row => row.id)).size !== raw.releases.length) return null
  return { catalog_revision: raw.catalog_revision, observed_at: raw.observed_at, status: raw.status, releases: raw.releases }
}

function validResult(raw: Record<string, unknown>): boolean {
  const { result_generation, result_profile_revision, result_epoch } = raw
  return (result_generation === null || sequence(result_generation, 1))
    && (result_profile_revision === null || sequence(result_profile_revision))
    && (result_epoch === null || opaque(result_epoch))
}

function validReceiptIdentity(raw: Record<string, unknown>, nodeUuid: string): boolean {
  return raw.node_uuid === nodeUuid && phases.has(raw.phase) && opaque(raw.operation_id) && opaque(raw.release_id)
    && opaque(raw.version) && typeof raw.activation_ready === 'boolean'
}

function validPreparation(raw: Record<string, unknown>, nodeUuid: string): raw is BlazeReplacement {
  if (!validReceiptIdentity(raw, nodeUuid) || !stamp(raw.expires_at)) return false
  if (typeof raw.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(raw.fingerprint)) return false
  if (typeof raw.archive_digest !== 'string' || !digest.test(raw.archive_digest)) return false
  if (!sequence(raw.base_generation, 1) || !sequence(raw.base_profile_revision) || !validResult(raw)) return false
  return raw.reason === undefined || raw.reason === null || opaque(raw.reason)
}

export function parseReplacement(raw: unknown, nodeUuid: string): BlazeReplacement | null {
  return record(raw) && validPreparation(raw, nodeUuid) ? raw : null
}

function exactRunning(lifecycle: RuntimeState | null): lifecycle is RuntimeState {
  return lifecycle?.status === 'running' && sequence(lifecycle.generation, 1)
    && lifecycle.applied_generation === lifecycle.generation && stamp(lifecycle.reported_at)
}
function profileMatches(profile: ProfileState, generation: number): boolean {
  if (!profile.configured) return profile.revision === 0
  return profile.generation === generation && profile.status === 'applied' && profile.applied_revision === profile.revision
}

export function replacementFence(lifecycle: RuntimeState | null, profile: ProfileState | null): ReplacementFence | null {
  if (!exactRunning(lifecycle) || !profile || !sequence(profile.revision) || !profileMatches(profile, lifecycle.generation)) return null
  return { expected_generation: lifecycle.generation, expected_profile_revision: profile.revision }
}

export function prepareReplacement(catalog: ArchiveCatalog, releaseId: string, fence: ReplacementFence): PrepareReplacement | null {
  if (catalog.status !== 'ready') return null
  const target = catalog.releases.find(row => row.id === releaseId && row.status === 'preparable')
  return target ? { ...fence, release_id: target.id, catalog_revision: catalog.catalog_revision, expected_digest: target.archive_digest } : null
}

export function samePrepare(left: PrepareReplacement, right: PrepareReplacement | null): boolean {
  return right !== null && left.release_id === right.release_id && left.catalog_revision === right.catalog_revision
    && left.expected_digest === right.expected_digest && left.expected_generation === right.expected_generation
    && left.expected_profile_revision === right.expected_profile_revision
}

export function confirmableReplacement(operation: BlazeReplacement, fence: ReplacementFence | null, now: number): boolean {
  if (!fence || operation.phase !== 'prepared' || !operation.activation_ready || !operation.fingerprint) return false
  return stamp(operation.expires_at) && Date.parse(operation.expires_at) > now
    && operation.base_generation === fence.expected_generation && operation.base_profile_revision === fence.expected_profile_revision
}

export function confirmedArchiveRuntime(lifecycle: RuntimeState | null) {
  if (!exactRunning(lifecycle) || lifecycle.execution_provider !== BLAZE_ARCHIVE_PROVIDER) return null
  const { archive_digest, reported_version, generation, reported_at } = lifecycle
  if (typeof archive_digest !== 'string' || !digest.test(archive_digest) || !opaque(reported_version) || !stamp(reported_at)) return null
  return { image: archive_digest, version: reported_version, generation, reportedAt: reported_at }
}

export function replacementReadback(operation: BlazeReplacement, lifecycle: RuntimeState | null, profile: ProfileState | null): boolean {
  if (operation.phase !== 'running' || !operation.result_epoch || operation.result_generation === null
    || operation.result_generation <= operation.base_generation || !profile) return false
  const runtime = confirmedArchiveRuntime(lifecycle)
  if (!runtime || runtime.generation !== operation.result_generation || runtime.version !== operation.version) return false
  if (operation.archive_digest !== runtime.image) return false
  return profile.revision === operation.result_profile_revision && profileMatches(profile, runtime.generation)
}
