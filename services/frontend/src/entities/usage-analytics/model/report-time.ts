import { dateUtils } from '@/shared/lib/dateFormatter'

export const HOUR_MS = 3600000

/** Local calendar arithmetic. Midnight-to-midnight may be 23 or 25 hours. */
export function localMidnight(time: number, days = 0) {
  const d = new Date(time)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime()
}

export function localInput(time: number) {
  const d = new Date(time)
  return new Date(time - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

// The source records one fact per UTC hour. Include exactly those whose
// timestamps fall in the requested local interval, also for fractional offsets.
export function firstObservation(time: number) {
  return Math.ceil(time / HOUR_MS) * HOUR_MS
}

export function setReportZone(query: URLSearchParams) {
  if (query.get('period') === 'day' && !query.has('all_time')) query.set('timezone', dateUtils.getSystemTimeZone())
}
