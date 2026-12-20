import { subscribeToEvents } from '@/shared/api/server-events'
import { connectionEvent, type ConnectionState } from '../model/connection-snapshot'
import type { ServerAssignment } from '../model/server-assignments'

type Source = Pick<ServerAssignment, 'node_uuid' | 'engine' | 'generation'>

export function followConnections({ node_uuid, engine, generation }: Source, update: (state: ConnectionState) => void) {
  const query = new URLSearchParams({ engine, generation: String(generation) })
  const close = subscribeToEvents({
    path: '/api/node-registry/nodes/' + encodeURIComponent(node_uuid) + '/runtime/connections/stream?' + query,
    events: ['connections'],
    disconnected: () => update({ status: 'lost' }),
    receive(_, value) {
      const snapshot = connectionEvent.parse(value)
      if (snapshot.status !== 'ready' && snapshot.status !== 'waiting') close()
      update(snapshot)
    },
  })
  return close
}
