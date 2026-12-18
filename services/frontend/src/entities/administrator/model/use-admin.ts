import { useGetCurrentAdmin } from '@/shared/api/generated'

function currentAdminQueryOptions() {
  return {
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    retry: 2,
    refetchOnReconnect: 'always' as const,
  }
}

export const useAdmin = () => {
  const { data: admin, isLoading, error, refetch } = useGetCurrentAdmin({
    query: currentAdminQueryOptions(),
  })
  const clearAdmin = () => { void refetch() }
  return { admin: admin || null, isLoading, error: error as Error | null, clearAdmin }
}
