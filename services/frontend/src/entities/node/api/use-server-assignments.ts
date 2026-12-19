import { useQuery } from '@tanstack/react-query'
import { $fetch } from '@/shared/api/http'
import { indexServerAssignments, type ServerAssignment } from '../model/server-assignments'
import { NODE_STATUS_REFRESH_MS } from '../model/node-wss-presence'

const path = '/api/cores/server-assignments'

export function useServerAssignments(enabled: boolean) {
  const query = useQuery({
    queryKey: [path],
    enabled,
    queryFn: async ({ signal }) => {
      const result = await $fetch<{ assignments: ServerAssignment[] }>(path, { signal, retry: 0 })
      return result.assignments
    },
    select: indexServerAssignments,
    refetchInterval: query => query.state.data?.some(row => row.runtime_status === 'pending') ? 3000 : NODE_STATUS_REFRESH_MS,
    retry: false,
  })
  return { ...query, data: enabled && !query.isError ? query.data : undefined }
}
