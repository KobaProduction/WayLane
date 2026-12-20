import { useEffect, useState } from 'react'
import { followConnections, type ConnectionState, type ServerAssignment } from '@/entities/node'

export function useConnections({ node_uuid, engine, generation }: ServerAssignment) {
  const [state, setState] = useState<ConnectionState>({ status: 'waiting' })
  const [revision, retry] = useState(0)
  useEffect(() => {
    setState({ status: 'waiting' })
    return followConnections({ node_uuid, engine, generation }, setState)
  }, [node_uuid, engine, generation, revision])
  return { state, retry: () => retry(value => value + 1) }
}
