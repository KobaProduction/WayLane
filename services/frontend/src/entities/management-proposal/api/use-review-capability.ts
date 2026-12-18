import { useQuery } from '@tanstack/react-query'
import { $fetch } from '@/shared/api/http'

export function useReviewCapability(owner: boolean) {
  return useQuery({
    queryKey: ['management-capabilities', owner],
    enabled: owner,
    staleTime: 30_000,
    retry: false,
    queryFn: ({ signal }) => $fetch<{ proposal_review: boolean }>('/api/management-capabilities', { signal, retry: 0 }),
  })
}
