import { getGetHostsQueryKey, getHosts, type BaseHost } from '@/shared/api/generated'
import { useQuery } from '@tanstack/react-query'

export function useHostTransportTargets(isDialogOpen: boolean, isTransportOpen: boolean) {
  const { data: hosts = [], isLoading: isLoadingHosts } = useQuery({
    queryKey: getGetHostsQueryKey(),
    queryFn: () => getHosts(),
    enabled: isDialogOpen && isTransportOpen,
    select: (data: BaseHost[]) => data.filter((host: BaseHost) => host.id != null),
  })
  return { hosts, isLoadingHosts }
}
