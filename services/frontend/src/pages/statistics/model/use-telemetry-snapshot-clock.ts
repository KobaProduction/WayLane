import { useEffect, useState } from 'react'
import { WSS_OBSERVATION_MAX_AGE_MS } from '@/entities/node'

/** One local boundary per successful snapshot, no interval or network refresh. */
export function useTelemetrySnapshotClock(checkedAt: number | null) {
  const [, markExpiry] = useState(0)
  useEffect(() => {
    if (checkedAt === null) return
    const delay = checkedAt + WSS_OBSERVATION_MAX_AGE_MS - Date.now()
    if (delay <= 0) return
    const timer = window.setTimeout(() => markExpiry(checkedAt), delay)
    return () => window.clearTimeout(timer)
  }, [checkedAt])
  return Date.now()
}
