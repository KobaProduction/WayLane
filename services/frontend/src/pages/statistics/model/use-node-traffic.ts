import { useQuery } from '@tanstack/react-query'
import type { NodeTelemetrySummary } from '@/entities/node'
import { readTunnelTraffic } from '@/entities/usage-analytics'

export type ServerObservation = NodeTelemetrySummary['nodes'][number]

export type TunnelScope = {
  nodeId: string; subscriptionId: string; start: string | null; end: string | null; revision: string
}

export function useTunnelUsage({ nodeId, subscriptionId, start, end, revision }: TunnelScope, offset: number) {
  const params = new URLSearchParams({ node_uuid: nodeId, subscription_uuid: subscriptionId, offset: String(offset) })
  if (start && end) {
    params.set('start', start)
    params.set('end', end)
  } else params.set('all_time', 'true')
  const query = params.toString()
  return useQuery({
    queryKey: ['node-tunnels', query, revision],
    queryFn: ({ signal }) => readTunnelTraffic(query, signal),
    placeholderData: (data, previous) => previous?.queryKey[1] === query ? data : undefined,
    gcTime: 30_000,
  })
}
