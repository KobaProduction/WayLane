import { useEffect, useState } from 'react'
import { subscribeToEvents } from '@/shared/api/server-events'
import type { ServerAssignment } from '@/entities/node'
import type { CoreEvent } from './group-core-events'

type Phase = 'loading' | 'live' | 'lost' | 'failed'

function logPath({ node_uuid, engine, generation }: ServerAssignment) {
  const path = '/api/node-registry/nodes/' + encodeURIComponent(node_uuid) + '/runtime/logs/stream'
  return path + '?' + new URLSearchParams({ engine, generation: String(generation) })
}

export function useCoreLogs(row: ServerAssignment) {
  const [{ lines, phase }, setLog] = useState<{ lines: CoreEvent[]; phase: Phase }>({ lines: [], phase: 'loading' })
  const [paused, setPaused] = useState(false)
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (paused) return
    const setPhase = (phase: Phase) => setLog(old => ({ ...old, phase }))
    setPhase('loading')
    const close = subscribeToEvents({
      path: logPath(row), events: ['core.logs', 'core.error', 'keepalive'],
      disconnected: () => setPhase('lost'),
      receive(type, data) {
        if (type === 'core.error') { close(); setPhase('failed') }
        if (type === 'core.logs' && Array.isArray(data)) setLog({ lines: data, phase: 'live' })
      },
    })
    return close
  }, [row.node_uuid, row.engine, row.generation, paused, revision])
  return { lines, phase, paused, toggle: () => setPaused(!paused), retry: () => refresh(n => n + 1) }
}
