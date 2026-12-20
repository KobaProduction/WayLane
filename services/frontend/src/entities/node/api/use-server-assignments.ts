import { useEffect } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { $fetch } from '@/shared/api/http'
import { subscribeToEvents } from '@/shared/api/server-events'
import { indexServerAssignments, type ServerAssignment } from '../model/server-assignments'

export const assignmentKey = ['/api/cores/server-assignments'] as const
const streams = new Map<QueryClient, { close: () => void; users: number }>()

export async function readAssignments(signal: AbortSignal) {
  const result = await $fetch<{ assignments: ServerAssignment[] }>(assignmentKey[0], { signal, timeout: 15000, retry: 0 })
  return indexServerAssignments(result.assignments)
}

export function assignmentInvalidator(client: QueryClient) {
  let pending = false
  let reading = false
  return async function invalidate() {
    pending = true
    if (reading) return
    reading = true
    try {
      while (pending) {
        pending = false
        const current = client.getQueryCache().find({ queryKey: assignmentKey })
        await current?.promise?.catch(() => undefined)
        await client.invalidateQueries({ queryKey: assignmentKey })
      }
    } finally { reading = false }
  }
}

function start(client: QueryClient) {
  const invalidate = assignmentInvalidator(client)
  const close = subscribeToEvents({
    path: '/api/node-registry/assignments/stream',
    events: ['assignments.changed', 'keepalive'],
    disconnected: invalidate,
    receive(type) { if (type === 'assignments.changed') invalidate() },
  })
  return { close, users: 0 }
}

function listen(client: QueryClient) {
  const stream = streams.get(client) ?? start(client)
  streams.set(client, stream)
  stream.users++
  return () => {
    if (--stream.users === 0) {
      stream.close()
      streams.delete(client)
    }
  }
}

export function useServerAssignments(enabled: boolean, stream: 'dedicated' | 'presence' = 'dedicated') {
  const client = useQueryClient()
  useEffect(() => enabled && stream === 'dedicated' ? listen(client) : undefined, [client, enabled, stream])
  const query = useQuery({
    queryKey: assignmentKey, enabled,
    queryFn: ({ signal }) => readAssignments(signal),
    refetchInterval: 180000, retry: false,
  })
  return { ...query, data: enabled && !query.isError ? query.data : undefined }
}
