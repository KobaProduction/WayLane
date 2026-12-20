import type { NodeControlEvent } from './event-record'
import { nodeEventTimestamp } from './node-event-time'

export function eventReason(event: NodeControlEvent, history: readonly NodeControlEvent[]) {
  if (!event.core_id || event.generation === null) return { code: event.error_code }
  const sameCore = history.filter(row => row.core_id === event.core_id && row.kind === event.kind)
  const reports = sameCore.filter(row => row.generation === event.generation && row.status === event.status)
  const known = new Set(reports.map(row => row.error_code).filter(Boolean))
  const related = !event.error_code && known.size === 1 ? [...known][0] : undefined
  const when = nodeEventTimestamp(event.timestamp)
  const later = sameCore.filter(row => row.generation !== null && row.generation >= (event.generation ?? 0)
    && nodeEventTimestamp(row.timestamp) > when && (row.status === 'running' || row.status === 'stopped'))
  const next = later.sort((a, b) => nodeEventTimestamp(a.timestamp) - nodeEventTimestamp(b.timestamp))[0]
  return { code: event.error_code, related, next }
}

export function followUpKey(next: NodeControlEvent) {
  if (next.status === 'stopped') return 'stopped'
  return ['reconfigure', 'sync_users', 'update'].includes(next.operation ?? '') ? 'applied' : 'started'
}
