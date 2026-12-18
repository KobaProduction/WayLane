import { nodeEventTimestamp, type NodeControlEvent } from '@/entities/node-event'

const hour = 60 * 60 * 1000
const periodDuration = { '1h': hour, '24h': 24 * hour, '7d': 7 * 24 * hour } as const
export const EVENT_PERIODS = ['loaded', '1h', '24h', '7d'] as const
export type EventPeriod = typeof EVENT_PERIODS[number]

export function eventPeriod(value: string | null): EventPeriod {
  return EVENT_PERIODS.find(period => period === value) ?? 'loaded'
}

/** A local time-filter over the fetched window, never a request for older events. */
export function matchesEventPeriod(event: Pick<NodeControlEvent, 'timestamp'>, period: EventPeriod, fetchedAt: number) {
  if (period === 'loaded') return true
  const recordedAt = nodeEventTimestamp(event.timestamp)
  return Number.isFinite(recordedAt) && recordedAt <= fetchedAt && recordedAt >= fetchedAt - periodDuration[period]
}

export function eventSnapshotRange(events: readonly Pick<NodeControlEvent, 'timestamp'>[]) {
  let oldest = Infinity
  let newest = -Infinity
  for (const event of events) {
    const recordedAt = nodeEventTimestamp(event.timestamp)
    if (!Number.isFinite(recordedAt)) continue
    oldest = Math.min(oldest, recordedAt)
    newest = Math.max(newest, recordedAt)
  }
  return Number.isFinite(oldest) ? { oldest, newest } : null
}
