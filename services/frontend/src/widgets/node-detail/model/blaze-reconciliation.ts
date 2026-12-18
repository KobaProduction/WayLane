import type { Lifecycle, Profile } from './blaze-node-profile'

type ReconciliationState = 'unconfigured' | 'pending' | 'confirmed' | 'mismatch' | 'error' | 'unknown'
type ReconciliationRow = {
  kind: 'runtime' | 'profile'
  state: ReconciliationState
  desired: number | null
  applied: number | null
  reported: string | null
}

function generation(value: number | null | undefined, minimum: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum ? value : null
}

function recordedDate(value: string | null | undefined) {
  return value && Number.isFinite(Date.parse(value)) ? value : null
}

function reconciliationState(row: Omit<ReconciliationRow, 'state'>, status: string | undefined, sameRuntime: boolean): ReconciliationState {
  if (!sameRuntime || row.desired === null) return 'unknown'
  if (status === 'error') return 'error'
  if (status === 'pending') return 'pending'
  if (row.applied === null || row.applied > row.desired) return 'unknown'
  if (row.applied < row.desired) return 'mismatch'
  const supportedStatus = row.kind === 'runtime' ? status === 'running' || status === 'stopped' : status === 'applied'
  return supportedStatus && row.reported ? 'confirmed' : 'unknown'
}

function runtimeReconciliation(lifecycle: Lifecycle): ReconciliationRow {
  const row = {
    kind: 'runtime' as const,
    desired: generation(lifecycle.generation, 1),
    applied: generation(lifecycle.applied_generation, 1),
    reported: recordedDate(lifecycle.reported_at),
  }
  return { ...row, state: lifecycle.configured ? reconciliationState(row, lifecycle.status, true) : 'unconfigured' }
}

function profileReconciliation(profile: Profile, lifecycle: Lifecycle): ReconciliationRow {
  const row = {
    kind: 'profile' as const,
    desired: generation(profile.revision, 1),
    applied: generation(profile.applied_revision, 1),
    reported: recordedDate(profile.reported_at),
  }
  const runtime = generation(lifecycle.generation, 1)
  const sameRuntime = lifecycle.configured && runtime !== null && generation(profile.generation, 1) === runtime
  const state = profile.configured ? reconciliationState(row, profile.status, sameRuntime) : 'unconfigured'
  const acknowledgedRuntime = generation(lifecycle.applied_generation, 1) === runtime
  return { ...row, state: state === 'confirmed' && !acknowledgedRuntime ? 'unknown' : state }
}

export function blazeReconciliation(lifecycle: Lifecycle, profile: Profile | null): ReconciliationRow[] {
  const runtime = runtimeReconciliation(lifecycle)
  return profile ? [runtime, profileReconciliation(profile, lifecycle)] : [runtime]
}
