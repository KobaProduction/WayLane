import { useEffect, useState } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { assignmentInvalidator } from './use-server-assignments'
import { subscribeToEvents } from '@/shared/api/server-events'
import { mergeNodes, presenceUpdate, type PresenceUpdate } from '../model/presence-events'

type RefreshCatalog = (engine: string) => void
type Observe = (nodes: PresenceUpdate['nodes'], snapshot: boolean) => void
type Status = { observations: PresenceUpdate['observations'] | null; checkedAt: number | null }
const unknown: Status = { observations: null, checkedAt: null }

function invalidateReleases(value: unknown, refresh?: RefreshCatalog) {
  const engines = (value as { engines?: unknown } | null)?.engines
  if (!refresh || !Array.isArray(engines)) return
  for (const name of new Set(engines)) {
    if (name === 'xray' || name === 'blazecore') refresh(name)
  }
}

function listen(client: QueryClient, uuid: string | undefined, apply: Observe, setStatus: (value: Status) => void, refreshCatalog?: RefreshCatalog) {
  const invalidate = assignmentInvalidator(client)
  let observations: Status['observations'] = null
  return subscribeToEvents({
    path: '/api/node-registry/presence' + (uuid ? '?node_uuid=' + encodeURIComponent(uuid) : ''),
    events: ['nodes.snapshot', 'nodes.changed', 'keepalive', 'releases.changed', 'assignments.changed'],
    disconnected: () => { observations = null; setStatus(unknown) },
    receive(type, value) {
      if (type === 'assignments.changed') return void invalidate()
      if (type === 'releases.changed') return invalidateReleases(value, refreshCatalog)
      if (type !== 'keepalive') {
        const snapshot = type === 'nodes.snapshot'
        const update = presenceUpdate(value, uuid)
        observations = mergeNodes(observations ?? [], update.observations, snapshot)
        apply(update.nodes, snapshot)
      }
      if (observations) setStatus({ observations, checkedAt: Date.now() })
    },
  })
}

export function useNodePresence(enabled: boolean, apply: Observe, uuid?: string, refreshCatalog?: RefreshCatalog) {
  const client = useQueryClient()
  const [status, setStatus] = useState<Status>(unknown)
  useEffect(() => {
    setStatus(unknown)
    if (enabled) return listen(client, uuid, apply, setStatus, refreshCatalog)
  }, [client, enabled, apply, uuid, refreshCatalog])
  return enabled ? status : unknown
}
