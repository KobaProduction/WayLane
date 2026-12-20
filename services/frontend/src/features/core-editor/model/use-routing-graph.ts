import { useQuery } from '@tanstack/react-query'
import { $fetch } from '@/shared/api/http'
import type { NativeRoutingGraph } from './blaze/runtime-snapshots'

/** Only the server snapshot is shared. Each section overlays the current unsaved draft. */
export function useRoutingGraph(configId: string, revision: number, enabled = true) {
  const endpoint = `/api/core-configurations/blazecore/${configId}/routing-links`
  const query = useQuery({
    queryKey: [endpoint, 'json-v1', revision],
    queryFn: () => $fetch<NativeRoutingGraph>(endpoint, { retry: 0, query: { editor_format: 'json-v1' } }),
    enabled,
    retry: false,
    staleTime: 60_000,
  })
  return {
    savedGraph: enabled && !query.isError ? query.data ?? null : null,
    loading: enabled && query.isFetching,
    error: enabled && query.isError,
    refresh: async () => { await query.refetch() },
  }
}
