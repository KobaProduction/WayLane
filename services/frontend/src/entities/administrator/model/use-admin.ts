import { type AdminDetails, useGetCurrentAdmin } from '@/shared/api/generated'
import { useLoaderData } from 'react-router'

function currentAdminQueryOptions(initialData: AdminDetails) {
  return {
    initialData,
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    refetchOnMount: !initialData,
    retry: 2,
    refetchOnReconnect: 'always' as const,
  }
}

export const useAdmin = () => {
  const initialData = useLoaderData() as AdminDetails
  const { data: admin, isLoading, error, refetch } = useGetCurrentAdmin({
    query: currentAdminQueryOptions(initialData),
  })
  const clearAdmin = () => { void refetch() }
  return { admin: admin || null, isLoading, error: error as Error | null, clearAdmin }
}
