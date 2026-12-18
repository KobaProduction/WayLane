import { useQuery } from '@tanstack/react-query'
import { getGetSystemResourceStatsQueryOptions } from '@/shared/api/generated'

const SYSTEM_VERSION_STALE_TIME = 5 * 60 * 1000

interface UseSystemVersionOptions {
  enabled?: boolean
}

export function systemVersionQueryOptions(enabled: boolean) {
  return getGetSystemResourceStatsQueryOptions<string | null>({
    query: {
      enabled,
      select: stats => stats?.version ?? null,
      staleTime: SYSTEM_VERSION_STALE_TIME,
      gcTime: SYSTEM_VERSION_STALE_TIME * 2,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
      retry: 1,
    },
  })
}

export function useSystemVersion(options: UseSystemVersionOptions = {}) {
  const enabled = options.enabled ?? true
  const { data, isLoading, isError } = useQuery(systemVersionQueryOptions(enabled))

  return {
    currentVersion: enabled ? (data ?? null) : null,
    isLoading: enabled ? isLoading : false,
    isError: enabled ? isError : false,
  }
}
