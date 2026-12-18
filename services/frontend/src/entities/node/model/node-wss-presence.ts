import type { NodeWssObservation } from './node-registry-types'

export type WssPresence = 'recent' | 'stale' | 'unknown'

export const WSS_OBSERVATION_MAX_AGE_MS = 90_000
export const NODE_STATUS_REFRESH_MS = 30_000

export function wssSnapshotExpired(checkedAt: number | null, now = Date.now()): boolean {
  return checkedAt === null || now - checkedAt >= WSS_OBSERVATION_MAX_AGE_MS
}

export function wssObservationState(row: NodeWssObservation | undefined, checkedAt: number | null, now = Date.now()): WssPresence {
  if (!row || wssSnapshotExpired(checkedAt, now)) return 'unknown'
  return row.wss_fresh === true ? 'recent' : row.wss_fresh === false ? 'stale' : 'unknown'
}

/** A past observation is not a live socket state. Expired snapshots are unknown. */
export function observedWssPresence(
  nodeUuid: string,
  checkedAt: number | null,
  observations: readonly NodeWssObservation[] | null,
  now = Date.now(),
): WssPresence {
  if (!observations || wssSnapshotExpired(checkedAt, now)) return 'unknown'
  return wssObservationState(observations.find(item => item.node_uuid === nodeUuid), checkedAt, now)
}
