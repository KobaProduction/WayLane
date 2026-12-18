import { $fetch } from '@/shared/api/http'
import type { NodeTelemetrySummary } from '../model/node-registry-types'

export const nodeTelemetryQueryKey = ['statistics-node-telemetry'] as const

export function readNodeTelemetry(signal: AbortSignal) {
  return $fetch<NodeTelemetrySummary>('/api/node-registry/analytics/summary', { signal })
}
