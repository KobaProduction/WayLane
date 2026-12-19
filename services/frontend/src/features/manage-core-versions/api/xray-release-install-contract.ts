import { exactReleaseId, isRecord, opaqueRevision, releaseVersionSyntax, stringMatches, wireStamp } from './core-release-contract'

const uuid4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const phases = new Set<unknown>(['preparing', 'prepared', 'confirming', 'running', 'failed', 'expired', 'rolled_back', 'rollback_unknown'])
type Phase = 'preparing' | 'prepared' | 'confirming' | 'running' | 'failed' | 'expired' | 'rolled_back' | 'rollback_unknown'
export type XrayInstallScope = { nodeUuid: string; base: string }
export type XrayInstallInput = { release_id: string; catalog_revision: string; expected_generation: number }
export type XrayInstallReceipt = {
  node_uuid: string; operation_id: string; phase: Phase; fingerprint: string; release_id: string; version: string
  base_generation: number; expires_at: string; activation_ready: boolean; result_generation: number | null
  result_version: string | null; active_generation?: number | null; active_version?: string | null
}
export type XrayRuntimeRead = {
  generation: number; applied_generation: number | null; runtime_status: string; reported_at: string | null
  source_core_id?: number | null
}

function sequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function runningXrayGeneration(runtime: XrayRuntimeRead | null, generation?: number | null): boolean {
  return runtime !== null && sequence(runtime.generation) && runtime.generation === runtime.applied_generation
    && (generation === undefined || runtime.generation === generation)
    && runtime.runtime_status === 'running' && wireStamp(runtime.reported_at)
}

function matchesReceiptIdentity(raw: Record<string, unknown>, nodeUuid: string) {
  return raw.node_uuid === nodeUuid && phases.has(raw.phase) && stringMatches(raw.operation_id, uuid4)
    && stringMatches(raw.fingerprint, opaqueRevision) && stringMatches(raw.release_id, exactReleaseId)
    && wireStamp(raw.expires_at) && typeof raw.activation_ready === 'boolean'
}

function validReceiptEvidence(raw: Record<string, unknown>) {
  const { base_generation, result_generation, result_version, active_generation, active_version } = raw
  return sequence(base_generation) && (result_generation === null || sequence(result_generation))
    && (result_version === null || stringMatches(result_version, releaseVersionSyntax))
    && (active_generation == null || sequence(active_generation))
    && (active_version == null || stringMatches(active_version, releaseVersionSyntax))
}

export function parseXrayInstallReceipt(raw: unknown, nodeUuid: string): XrayInstallReceipt | null {
  if (!isRecord(raw) || !matchesReceiptIdentity(raw, nodeUuid) || !validReceiptEvidence(raw)) return null
  return stringMatches(raw.version, releaseVersionSyntax) ? raw as XrayInstallReceipt : null
}

export function parseXrayRuntime(raw: unknown): XrayRuntimeRead | null {
  if (!isRecord(raw) || raw.configured !== true || !sequence(raw.generation) || typeof raw.runtime_status !== 'string') return null
  const { generation, applied_generation, runtime_status, reported_at } = raw
  const source = raw.source_core_id
  return { generation, applied_generation: sequence(applied_generation) ? applied_generation : null,
    runtime_status, reported_at: wireStamp(reported_at) ? reported_at : null,
    ...(source === null || sequence(source) ? { source_core_id: source } : {}) }
}
