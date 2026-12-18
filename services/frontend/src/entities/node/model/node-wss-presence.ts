import type { NodeWssObservation } from './node-registry-types'

export type WssPresence = 'recent' | 'stale' | 'unknown'

const OBSERVATION_MAX_AGE_MS = 90_000
export const NODE_STATUS_REFRESH_MS = 30_000

/** A past observation is not a live socket state. Expired snapshots are unknown. */
export function observedWssPresence(
  nodeUuid: string,
  checkedAt: number | null,
  observations: readonly NodeWssObservation[] | null,
  now = Date.now(),
): WssPresence {
  if (checkedAt === null || !observations || now - checkedAt >= OBSERVATION_MAX_AGE_MS) return 'unknown'
  const row = observations.find(item => item.node_uuid === nodeUuid)
  if (!row) return 'unknown'
  return row.wss_fresh === true ? 'recent' : row.wss_fresh === false ? 'stale' : 'unknown'
}
